//! Simple keyterm vocabulary used to bias speech-to-text providers.
//!
//! Legacy `settings.json` entries containing `aliases`, `category`, `strict`,
//! or `enabled` continue to deserialize cleanly (extra fields are ignored).

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// One vocabulary keyterm entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VocabularyTerm {
    pub canonical: String,
}

impl VocabularyTerm {
    pub fn from_legacy_word(word: &str) -> Option<Self> {
        let canonical = word.trim().to_string();
        if canonical.is_empty() {
            return None;
        }
        Some(Self { canonical })
    }
}

/// Migrate legacy string list → keyterm entries (no loss of non-empty uniques).
pub fn migrate_from_strings(words: &[String]) -> Vec<VocabularyTerm> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for w in words {
        let Some(term) = VocabularyTerm::from_legacy_word(w) else {
            continue;
        };
        let key = term.canonical.to_lowercase();
        if seen.insert(key) {
            out.push(term);
        }
    }
    out
}

/// Normalize, drop blanks, and reject duplicate keyterms (case-insensitive).
pub fn normalize_and_validate(terms: Vec<VocabularyTerm>) -> Result<Vec<VocabularyTerm>, String> {
    let mut cleaned = Vec::new();
    let mut canonical_keys: HashSet<String> = HashSet::new();

    for mut t in terms {
        t.canonical = t.canonical.trim().to_string();
        if t.canonical.is_empty() {
            continue;
        }
        let ckey = t.canonical.to_lowercase();
        if !canonical_keys.insert(ckey) {
            return Err(format!(
                "Termo duplicado: \"{}\" já existe no vocabulário.",
                t.canonical
            ));
        }
        cleaned.push(t);
    }
    Ok(cleaned)
}

/// Keyterm spellings for simple prompt lists.
pub fn canonical_list(terms: &[VocabularyTerm]) -> Vec<String> {
    terms
        .iter()
        .map(|t| t.canonical.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect()
}

/// Default product keyterm hint for recognizers.
pub fn default_sonora_term() -> VocabularyTerm {
    VocabularyTerm {
        canonical: "Sonora".into(),
    }
}

/// Add the product hint without overwriting user vocabulary.
pub fn ensure_default_product_terms(mut terms: Vec<VocabularyTerm>) -> Vec<VocabularyTerm> {
    let needle = "sonora";
    let has = terms
        .iter()
        .any(|t| t.canonical.eq_ignore_ascii_case(needle));
    if !has {
        terms.insert(0, default_sonora_term());
    }
    terms
}

/// Short spelling hint for Whisper-style STT `prompt` fields. Whisper only reads the
/// tail (~224 tokens) of the prompt, so the list is capped.
pub fn whisper_prompt_hint(terms: &[VocabularyTerm]) -> Option<String> {
    const MAX_CHARS: usize = 600;
    let mut hint = String::new();
    for term in terms {
        let canonical = term.canonical.trim();
        if canonical.is_empty() {
            continue;
        }
        let separator = if hint.is_empty() { "" } else { ", " };
        if hint.chars().count() + separator.len() + canonical.chars().count() > MAX_CHARS {
            break;
        }
        hint.push_str(separator);
        hint.push_str(canonical);
    }
    (!hint.is_empty()).then(|| format!("{hint}."))
}

/// Format plain keyterms list for multimodal OpenRouter audio prompts.
pub fn format_glossary_for_prompt(terms: &[VocabularyTerm]) -> String {
    let mut lines = Vec::new();
    for t in terms {
        let canonical = t.canonical.trim();
        if !canonical.is_empty() {
            lines.push(format!("- {canonical}"));
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrate_legacy_strings_no_loss() {
        let words = vec![
            "Sonora".into(),
            "  ".into(),
            "Tokio".into(),
            "sonora".into(),
        ];
        let terms = migrate_from_strings(&words);
        assert_eq!(terms.len(), 2);
        assert_eq!(terms[0].canonical, "Sonora");
        assert_eq!(terms[1].canonical, "Tokio");
    }

    #[test]
    fn reject_duplicate_canonical() {
        let terms = vec![
            VocabularyTerm {
                canonical: "Foo".into(),
            },
            VocabularyTerm {
                canonical: "foo".into(),
            },
        ];
        assert!(normalize_and_validate(terms).is_err());
    }

    #[test]
    fn whisper_hint_lists_terms_and_is_capped() {
        let term = |canonical: &str| VocabularyTerm {
            canonical: canonical.into(),
        };
        assert_eq!(
            whisper_prompt_hint(&[term("Sonora"), term("Tauri")]).as_deref(),
            Some("Sonora, Tauri.")
        );
        assert_eq!(whisper_prompt_hint(&[]), None);
        let many = (0..500)
            .map(|index| term(&format!("Termo{index}")))
            .collect::<Vec<_>>();
        assert!(whisper_prompt_hint(&many).unwrap().chars().count() <= 601);
    }

    #[test]
    fn glossary_format_lists_keyterms_only() {
        let terms = vec![VocabularyTerm {
            canonical: "gsk_key".into(),
        }];
        assert_eq!(format_glossary_for_prompt(&terms), "- gsk_key");
    }

    #[test]
    fn deserialize_legacy_structured_term_ignores_extra_fields() {
        let legacy = r#"{"canonical":"provider-routing.json","aliases":["provider routing json"],"category":"file","strict":true,"enabled":true}"#;
        let back: VocabularyTerm = serde_json::from_str(legacy).unwrap();
        assert_eq!(
            back,
            VocabularyTerm {
                canonical: "provider-routing.json".into(),
            }
        );
    }
}
