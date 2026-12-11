### Scenario: Answering an interactive card confirms it in the card instead of posting a message

**Not proven: the scenario could not run on base `ace4a19e06` (LOCATOR_NOT_FOUND: locator did not become visible: getByRole("status").filter({ hasText: "Answer sent" })). The app ran and the scenario stopped before its assertion: fix the scenario and run it again.**

|  | Base `ace4a19e06` | Head `647b86892d` |
| --- | --- | --- |
| Result | ⚠️ could not run<br>LOCATOR_NOT_FOUND: locator did not become visible: getByRole("status").filter({ hasText: "Answer sent" }) | ✅ passed |
| 1 actions open | ![Base ace4a19e06: 1 actions open](base/001-1-actions-open.png) | ![Head 647b86892d: 1 actions open](head/001-1-actions-open.png) |
| failure | ![Base ace4a19e06: failure](base/002-failure.png) |  |
| 2 actions answer sent |  | ![Head 647b86892d: 2 actions answer sent](head/002-2-actions-answer-sent.png) |
| 2 actions summary |  | ![Head 647b86892d: 2 actions summary](head/003-2-actions-summary.png) |
| 1 choice open |  | ![Head 647b86892d: 1 choice open](head/004-1-choice-open.png) |
| 2 choice answer sent |  | ![Head 647b86892d: 2 choice answer sent](head/005-2-choice-answer-sent.png) |
| 2 choice summary |  | ![Head 647b86892d: 2 choice summary](head/006-2-choice-summary.png) |
| 3 choice details |  | ![Head 647b86892d: 3 choice details](head/007-3-choice-details.png) |
| 1 checklist open |  | ![Head 647b86892d: 1 checklist open](head/008-1-checklist-open.png) |
| 2 checklist answer sent |  | ![Head 647b86892d: 2 checklist answer sent](head/009-2-checklist-answer-sent.png) |
| 2 checklist summary |  | ![Head 647b86892d: 2 checklist summary](head/010-2-checklist-summary.png) |
| 1 form open |  | ![Head 647b86892d: 1 form open](head/011-1-form-open.png) |
| 2 form answer sent |  | ![Head 647b86892d: 2 form answer sent](head/012-2-form-answer-sent.png) |
| 2 form summary |  | ![Head 647b86892d: 2 form summary](head/013-2-form-summary.png) |
| 3 form details |  | ![Head 647b86892d: 3 form details](head/014-3-form-details.png) |
| 4 after reload |  | ![Head 647b86892d: 4 after reload](head/015-4-after-reload.png) |
| 5 failing sending |  | ![Head 647b86892d: 5 failing sending](head/016-5-failing-sending.png) |
| 5 failing error in card |  | ![Head 647b86892d: 5 failing error in card](head/017-5-failing-error-in-card.png) |
| 6 queued summary |  | ![Head 647b86892d: 6 queued summary](head/018-6-queued-summary.png) |
| 6 queue removed card reopens |  | ![Head 647b86892d: 6 queue removed card reopens](head/019-6-queue-removed-card-reopens.png) |
