part of 'read_state_manager.dart';

Map<String, String> _decryptReadStateBatch(
  Uint8List key,
  Set<String> ciphertexts,
) {
  final decoded = <String, String>{};
  for (final ciphertext in ciphertexts) {
    try {
      decoded[ciphertext] = nip44Decrypt(key, ciphertext);
    } catch (_) {
      // Invalid ciphertext stays uncached and follows the normal decode path.
    }
  }
  return decoded;
}

class ReadStateCrypto {
  final Uint8List conversationKey;
  final String Function(Uint8List conversationKey, String ciphertext) _decrypt;
  final int _maxRetainedLength;

  /// Plaintext by ciphertext, least recently used first. Under one NIP-44
  /// key a ciphertext always decrypts the same, and each publish and resume
  /// re-reads up to [readStateFetchLimit] of our own blobs, so repeats of the
  /// pure-Dart, UI-isolate decrypt are served from this memo.
  final Map<String, String> _plaintextByCiphertext = {};
  int _retainedLength = 0;

  /// Upper bound on the code units the memo retains (keys and plaintexts).
  /// A slot's blob costs up to about 95,000, so this holds about 80 slots;
  /// a bound below the live slots' total would evict each entry before its
  /// next use (27 slots measured about 2.6M).
  static const defaultMaxRetainedLength = 8000000;

  ReadStateCrypto._(
    this.conversationKey, {
    String Function(Uint8List conversationKey, String ciphertext) decrypt =
        nip44Decrypt,
    int maxRetainedLength = defaultMaxRetainedLength,
  }) : _decrypt = decrypt,
       _maxRetainedLength = maxRetainedLength;

  /// Builds a crypto around a known key with a counting or bounded memo.
  @visibleForTesting
  ReadStateCrypto.forTesting(
    Uint8List conversationKey, {
    String Function(Uint8List conversationKey, String ciphertext) decrypt =
        nip44Decrypt,
    int maxRetainedLength = defaultMaxRetainedLength,
  }) : this._(
         conversationKey,
         decrypt: decrypt,
         maxRetainedLength: maxRetainedLength,
       );

  static ReadStateCrypto? tryCreate({
    required String nsec,
    required String pubkey,
  }) {
    try {
      final privkeyHex = nostr.Nip19.decode(payload: nsec).data;
      if (privkeyHex.isEmpty || pubkey.isEmpty) {
        return null;
      }
      return ReadStateCrypto._(getConversationKey(privkeyHex, pubkey));
    } catch (e) {
      debugPrint('[ReadStateManager] crypto init failed: $e');
      return null;
    }
  }

  /// Decode cold snapshot batches off the UI isolate, retaining the bounded
  /// memo so publication and live echoes reuse the same plaintext.
  Future<void> warm(List<NostrEvent> events) async {
    if (_decrypt != nip44Decrypt) return;
    final ciphertexts = events
        .map((event) => event.content)
        .where((value) => !_plaintextByCiphertext.containsKey(value))
        .toSet();
    if (ciphertexts.length < 8) return;
    final key = conversationKey;
    final decoded = await Isolate.run(
      () => _decryptReadStateBatch(key, ciphertexts),
    );
    decoded.forEach(_remember);
  }

  String encrypt(String plaintext) {
    final ciphertext = nip44Encrypt(conversationKey, plaintext);
    // The relay echoes this blob back, and the next publish fetches it.
    _remember(ciphertext, plaintext);
    return ciphertext;
  }

  /// Throws on a ciphertext that does not decrypt, every time: failures are
  /// never memoized.
  String decrypt(String ciphertext) {
    final known = _plaintextByCiphertext.remove(ciphertext);
    if (known != null) {
      // Most recently used goes last, so superseded blobs are evicted first.
      _plaintextByCiphertext[ciphertext] = known;
      return known;
    }
    final plaintext = _decrypt(conversationKey, ciphertext);
    _remember(ciphertext, plaintext);
    return plaintext;
  }

  void _remember(String ciphertext, String plaintext) {
    final cost = ciphertext.length + plaintext.length;
    if (cost > _maxRetainedLength) return;
    final replaced = _plaintextByCiphertext.remove(ciphertext);
    if (replaced != null) {
      _retainedLength -= ciphertext.length + replaced.length;
    }
    _plaintextByCiphertext[ciphertext] = plaintext;
    _retainedLength += cost;
    while (_retainedLength > _maxRetainedLength) {
      final oldest = _plaintextByCiphertext.keys.first;
      final dropped = _plaintextByCiphertext.remove(oldest)!;
      _retainedLength -= oldest.length + dropped.length;
    }
  }

  @visibleForTesting
  int get retainedLength => _retainedLength;
}
