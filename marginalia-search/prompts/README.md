# Prompts

Every instruction sent to the AI lives in this folder as plain text. Edit a file and save; the server reads
the files on each request, so no restart is needed.

Placeholders are written `{{name}}` and are filled in by the server. Using a name that is not listed for that
file makes the request fail with a clear error.

| File | Used for | Placeholders |
| --- | --- | --- |
| `main-system.txt` | System instructions for the main query | `{{format_rules}}` |
| `main-user.txt` | Message for the main query | `{{question}}` |
| `counterfactual-system.txt` | System instructions for the counterfactual query | `{{format_rules}}` |
| `counterfactual-user.txt` | Message for the counterfactual query | `{{question}}`, `{{main_query}}`, `{{earlier_queries}}` |
| `format-rules.txt` | Output rules shared by both system prompts | none |
| `no-question.txt` | Stands in for `{{question}}` when none was given (a query opened in a new tab) | none |
| `no-earlier-queries.txt` | Stands in for `{{earlier_queries}}` on the first page | none |
| `retry-feedback.txt` | Appended when the first answer was unusable and the AI is asked again | `{{problem}}` |

Keep two things true when you edit:

- The AI must answer with a single line of plain text. The server rejects answers with unbalanced
  parentheses or quotation marks, and counterfactual answers that repeat an earlier query.
- `counterfactual-system.txt` should keep the phrase "counterfactual search query" in its first line, which the
  test mocks use to tell the two calls apart.
