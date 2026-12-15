# Interface translations — review record

A translation ships in the store packages only once it is reviewed
(`docs/plan_i18n.md`, D4): its row here and its locale in `REVIEWED`
(`src/i18n/locales.ts`) go in together, and `test/i18n.test.ts` fails when the
two disagree. Until then it is a draft, carried only by a `--dev` build.

A review reads every message of the catalogue in the running extension, the
security texts of the pairing window line by line (`pairing_enter_detail`,
`pairing_bad_code_*`, `pairing_failed_interception_*`,
`pairing_failed_bad_answer_*`), and checks the glossary terms. Russian is
reviewed by the owner, every other language by a native speaker.

| Locale  | Reviewer | Date       | Catalogue commit | Notes                                                                         |
| ------- | -------- | ---------- | ---------------- | ----------------------------------------------------------------------------- |
| `ar`    | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
| `es`    | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
| `fr`    | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
| `hi`    | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
| `ko`    | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
| `pt_BR` | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
| `pt_PT` | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
| `ru`    | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
| `tr`    | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
| `uk`    | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
| `zh_CN` | owner    | 2026-12-15 | 38dc509          | The owner's release decision for 0.2.1. No native-speaker review is recorded. |
