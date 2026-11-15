use super::*;

fn content_message(fixture: &Fixture, content: &str, parent: Option<EventId>) -> Event {
    let thread = parent.map(|parent_event_id| ThreadRef {
        root_event_id: fixture.root.id,
        parent_event_id,
    });
    buzz_sdk::build_message(
        fixture.channel,
        content,
        thread.as_ref(),
        &[],
        false,
        &[],
        &[],
    )
    .unwrap()
    .sign_with_keys(&fixture.owner)
    .unwrap()
}

fn route(fixture: &Fixture, candidate: &Event, thread: &[Event]) -> Event {
    build_routed_message(
        fixture.channel,
        fixture.root.id,
        candidate,
        thread,
        &fixture.agent.public_key().to_hex(),
        "agent",
        "user",
    )
    .unwrap()
    .sign_with_keys(&fixture.bot)
    .unwrap()
}

#[test]
fn older_reply_target_survives_forwarding_after_the_topic_changes() {
    let fixture = Fixture::new();
    let pepsi = content_message(
        &fixture,
        "Pepsi Black: compare price per litre.",
        Some(fixture.root.id),
    );
    let cheese = content_message(
        &fixture,
        "Hard cheese: compare price per 100 g.",
        Some(fixture.root.id),
    );
    let candidate = content_message(&fixture, "and now?", Some(pepsi.id));
    let routed = route(
        &fixture,
        &candidate,
        &[
            fixture.root.clone(),
            pepsi.clone(),
            cheese.clone(),
            candidate.clone(),
        ],
    );
    let relation = parse_thread_relation(&routed).unwrap();
    assert_eq!(relation.root_event_id, fixture.root.id);
    assert_eq!(relation.parent_event_id, pepsi.id);
    assert!(routed
        .content
        .contains(&format!("Reply target: {}", pepsi.id)));
    assert!(routed.content.contains(&format!("> {}", pepsi.content)));
    assert!(!routed.content.contains(&cheese.content));
    assert!(routed.content.ends_with("Current request:\nand now?"));

    let decoded: Event = serde_json::from_str(&serde_json::to_string(&routed).unwrap()).unwrap();
    decoded.verify().unwrap();
    assert_eq!(decoded.content, routed.content);
    assert_eq!(
        parse_thread_relation(&decoded).unwrap().parent_event_id,
        pepsi.id
    );
}

#[test]
fn root_followups_and_new_topics_do_not_force_the_root_topic() {
    let fixture = Fixture::new();
    for parent in [None, Some(fixture.root.id)] {
        let candidate = content_message(&fixture, "another topic", parent);
        let root_id = if parent.is_some() {
            fixture.root.id
        } else {
            candidate.id
        };
        let routed = build_routed_message(
            fixture.channel,
            root_id,
            &candidate,
            std::slice::from_ref(&fixture.root),
            &fixture.agent.public_key().to_hex(),
            "agent",
            "user",
        )
        .unwrap()
        .sign_with_keys(&fixture.bot)
        .unwrap();
        let relation = parse_thread_relation(&routed).unwrap();
        assert_eq!(relation.root_event_id, root_id);
        assert_eq!(relation.parent_event_id, root_id);
        assert!(!routed.content.contains("Reply target:"));
        assert!(routed.content.ends_with("Current request:\nanother topic"));
    }
}

#[test]
fn missing_target_keeps_its_id_and_a_retrieval_hint_without_substitution() {
    let fixture = Fixture::new();
    let candidate = fixture.candidate(&[]);
    let mut wrong_channel = fixture.agent_reply.clone();
    wrong_channel.tags =
        nostr::Tags::from_list(vec![Tag::parse(["h", &Uuid::new_v4().to_string()]).unwrap()]);
    for thread in [vec![fixture.root.clone()], vec![wrong_channel]] {
        let routed = route(&fixture, &candidate, &thread);
        assert_eq!(
            parse_thread_relation(&routed).unwrap().parent_event_id,
            fixture.agent_reply.id
        );
        assert!(routed.content.contains("reply target was unavailable"));
        assert!(routed.content.contains(&format!(
            "buzz social event --event {}",
            fixture.agent_reply.id
        )));
        assert!(!routed.content.contains("Quoted prior message"));
    }
}

#[test]
fn long_unicode_quote_is_bounded_and_keeps_the_current_request_intact() {
    let fixture = Fixture::new();
    let parent = content_message(
        &fixture,
        &format!("{}\nQUOTE_END", "🧀".repeat(4_001)),
        Some(fixture.root.id),
    );
    let candidate = content_message(&fixture, "and now?", Some(parent.id));
    let routed = route(&fixture, &candidate, std::slice::from_ref(&parent));
    assert_eq!(routed.content.matches('🧀').count(), 4_000);
    assert!(!routed.content.contains("QUOTE_END"));
    assert!(routed.content.contains("Quote truncated"));
    assert!(routed
        .content
        .contains(&format!("buzz social event --event {}", parent.id)));
    assert!(routed.content.ends_with("Current request:\nand now?"));
}
