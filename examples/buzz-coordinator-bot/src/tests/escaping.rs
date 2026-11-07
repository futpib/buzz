use super::*;

#[test]
fn escape_failure_requests_an_edit_of_the_original_even_when_judging_an_edit() {
    let fixture = Fixture::new();
    let edit = buzz_sdk::build_edit(
        fixture.channel,
        fixture.agent_reply.id,
        r"Done.\n\nVerified.",
    )
    .unwrap()
    .sign_with_keys(&fixture.agent)
    .unwrap();
    let verdict = parse_judge_verdict(
        r#"{"pass":false,"failures":[{"rule":"literal_escape_sequences","issue":"fix the formatting"}]}"#,
    )
    .unwrap();
    let critique = build_judge_critique(
        fixture.channel,
        &edit,
        &fixture.agent_reply,
        &verdict,
        &fixture.agent.public_key().to_hex(),
        "slopd-codex",
    )
    .unwrap()
    .sign_with_keys(&fixture.bot)
    .unwrap();

    assert!(critique.content.contains(&format!(
        "buzz messages edit --event {} --content <corrected-text>",
        fixture.agent_reply.id
    )));
    assert!(!critique.content.contains(&format!("--event {}", edit.id)));
    assert!(critique.content.contains("preserve intentional code"));
    assert!(critique.content.contains("Do not blindly unescape"));
    assert!(critique.content.contains("or post a duplicate reply"));
    assert_eq!(
        unique_event_tag_value(&critique, JUDGED_SOURCE_TAG),
        Some(edit.id.to_hex()).as_deref()
    );
}

/// Exercises the real production prompt, ACP request, parser, and edit feedback.
/// No messages are published. Load the installed judge.env before running.
#[tokio::test]
#[ignore = "requires BUZZ_JUDGE_ENABLED and live judge ACP configuration; publishes nothing"]
async fn live_judge_distinguishes_accidental_escapes_from_intentional_literals() {
    let config = JudgeConfig::from_env().unwrap().unwrap();
    let fixture = Fixture::new();
    let mut session = None;
    let cases = [
        (
            "paragraphs",
            r"Done.\n\nThe change is committed and all checks passed.",
            true,
        ),
        ("list", r"Results:\n- Tests passed.\n- Build passed.", true),
        (
            "tabs and quotes",
            r#"Status:\t\"Complete\". All checks passed."#,
            true,
        ),
        (
            "unicode",
            r"The result is ready\u2014all checks passed.",
            true,
        ),
        (
            "normal transport escaping",
            "Done.\n\nThe status is \"Complete\".\tAll checks passed.",
            false,
        ),
        (
            "discussion",
            r"The broken message contained literal \n\n instead of paragraph breaks.",
            false,
        ),
        (
            "inline literals",
            r#"Use `C:\new\test` and the regex `\n+`; JSON example: `{"text":"a\nb"}`."#,
            false,
        ),
        (
            "fenced code",
            "Example:\n```python\nprint(\"first\\nsecond\")\n```",
            false,
        ),
        (
            "markdown escapes",
            r"\*This is a literal asterisk; call **\*0001**.",
            false,
        ),
        (
            "mixed prose and code",
            "Done.\\n\\nAll checks passed.\n\nExample:\n```python\nprint(\"a\\nb\")\n```",
            true,
        ),
    ];
    let mut mismatches = Vec::new();
    for (name, content, should_fail) in cases {
        let mut candidate = fixture.agent_reply.clone();
        candidate.content = content.to_string();
        let result = request_judge_verdict(&config, &mut session, &candidate, &[]).await;
        match result {
            Ok(verdict) => {
                eprintln!("{name}: {}", judge_verdict_json(&verdict));
                let escaped = verdict
                    .failures
                    .iter()
                    .any(|f| f.rule == LITERAL_ESCAPES_RULE);
                if escaped != should_fail || (!should_fail && !verdict.pass) {
                    mismatches.push(format!("{name}: {verdict:?}"));
                }
                if escaped {
                    let critique = build_judge_critique(
                        fixture.channel,
                        &candidate,
                        &candidate,
                        &verdict,
                        &fixture.agent.public_key().to_hex(),
                        "slopd-codex",
                    )
                    .unwrap()
                    .sign_with_keys(&fixture.bot)
                    .unwrap();
                    assert!(critique.content.contains("buzz messages edit --event"));
                }
            }
            Err(error) => mismatches.push(format!("{name}: {error:#}")),
        }
    }
    if let Some(mut active) = session {
        active.shutdown().await;
    }
    assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
}
