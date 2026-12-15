//! Heading outline for the editor's outline bar. Fence-aware single-pass
//! scanner: `#` lines inside ``` / ~~~ code fences are never headings.

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct OutlineHeading {
    pub level: u8,
    pub text: String,
    /// 0-based full-document line, so the frontend maps straight to
    /// `doc.line(line + 1)`.
    pub line: usize,
}

#[tauri::command]
pub fn markdown_headings(content: String) -> Vec<OutlineHeading> {
    outline_headings(&content)
}

fn outline_headings(content: &str) -> Vec<OutlineHeading> {
    let mut out = Vec::new();
    let mut fence: Option<(char, usize)> = None; // (marker char, marker length)

    for (i, line) in content.lines().enumerate() {
        let trimmed = line.trim_start();

        // Fence open/close tracking (``` or ~~~, length >= 3).
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let marker = trimmed.chars().next().unwrap();
            let len = trimmed.chars().take_while(|&c| c == marker).count();
            match fence {
                Some((open_marker, open_len)) => {
                    // A closing fence must use the same marker and be at
                    // least as long, with nothing but the marker on the line.
                    if marker == open_marker
                        && len >= open_len
                        && trimmed.chars().all(|c| c == marker || c.is_whitespace())
                    {
                        fence = None;
                    }
                }
                // "```code``` and text" is inline code, not an opening fence.
                None if marker == '`' && trimmed[len..].contains('`') => {}
                None => fence = Some((marker, len)),
            }
            continue;
        }
        if fence.is_some() {
            continue;
        }

        // ATX headings only, 1-6 hashes followed by a space.
        if let Some(rest) = line.strip_prefix('#') {
            let extra = rest.chars().take_while(|&c| c == '#').count();
            let level = 1 + extra;
            if level <= 6 {
                let after = &rest[extra..];
                if let Some(text) = after.strip_prefix(' ') {
                    let text = text.trim().trim_end_matches('#').trim().to_string();
                    if !text.is_empty() {
                        out.push(OutlineHeading {
                            level: level as u8,
                            text,
                            line: i,
                        });
                    }
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::outline_headings;

    #[test]
    fn lists_atx_headings_with_levels_and_lines() {
        let src = "# One\n\n## Two\n\ntext\n\n### Three\n";
        let out = outline_headings(src);
        assert_eq!(out.len(), 3);
        assert_eq!((out[0].level, out[0].line), (1, 0));
        assert_eq!((out[1].level, out[1].line), (2, 2));
        assert_eq!((out[2].level, out[2].line), (3, 6));
    }

    #[test]
    fn ignores_headings_inside_fences() {
        let src = "# Real\n```markdown\n## Fake\n```\n## Real Two\n";
        let out = outline_headings(src);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].text, "Real");
        assert_eq!(out[1].text, "Real Two");
    }

    #[test]
    fn inline_triple_backticks_do_not_hide_later_headings() {
        let out = outline_headings("```code``` here\n# Still a heading\n");
        assert_eq!(out.len(), 1);
    }

    #[test]
    fn tilde_fences_and_longer_close() {
        let src = "~~~\n# Fake\n~~~~\n# Real\n";
        let out = outline_headings(src);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].text, "Real");
    }
}
