# Bad tool vs good tool: `note` vs `create_note`

The model never reads a tool's code. It decides **whether** to call a tool, and **with what arguments**, only from the name, description and schema in `tools/list`. Both tools below save a note; only one of them tells the model how.

- Bad: [`src/tools/bad-note.ts`](src/tools/bad-note.ts) (never registered, never deployed)
- Good: [`src/tools/create-note.ts`](src/tools/create-note.ts)

## Side by side

| | Bad: `note` | Good: `create_note` |
|---|---|---|
| Name | `note`: create, read or delete? | Verb plus object, so the job is plain |
| Description | None | What it does, when to use it, what it does **not** do (edit, check duplicates) |
| Input | `data: string`, `type?: string` | `title` 1–120, `body` 1–2000, `kind` one of 5 values, each described with an example |
| Annotations | None, so hosts assume the worst | Not read-only, not destructive, not idempotent |
| Result | `"ok"` | Text summary plus the saved note, including its new **id** |
| Failure | Throws an opaque error | `isError` with what went wrong and what to try next |

## Why the good version gets called correctly more often

1. **It gets picked for the right request.** With only the word `note`, a model asked "what notes do I have?" may call `note` to read. Asked "save this", it may skip it. `create_note`'s description says when to use it, and its "does not edit" line stops the model from using it to change a note.
2. **The arguments come out right first time.** `data` gives no clue whether it should hold the title, the text or both, so each call guesses differently. Separate described fields, with limits and examples, leave nothing to guess.
3. **The enum gives the model the choices.** With `type: string` the model invents values ("phone call", "Call", "mtg") that can't be filtered or grouped later. `kind` lists the five valid values, and anything else is refused with that list.
4. **Bad calls fail early and clearly.** The bad schema accepts an empty string or a 50,000-character paste. The good one refuses both before any code runs, with an error naming the field, so the model can fix the call and retry.
5. **The next step is possible.** After `"ok"`, the model has no id, so it can't read, quote or delete the note it just made. `create_note` returns the id.
6. **Hosts can ask the right question.** Without annotations, Claude and ChatGPT can't tell a harmless call from a risky one, so they treat everything as risky and ask more often. `create_note` says what it changes.
7. **Failures become retries, not dead ends.** A thrown error tells the model nothing. A recoverable error says what to do next.

**In short:** a tool's name, description and schema are a prompt for the model. The bad tool leaves the model guessing on every call; the good one answers its questions before it asks them.
