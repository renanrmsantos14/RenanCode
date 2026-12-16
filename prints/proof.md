### Scenario: An image opened from a side chat reviews over the whole window

**Proven: the scenario fails on base `ace1963d61` and passes on head `a2acaa0ced`.**

|  | Base `ace1963d61` | Head `a2acaa0ced` |
| --- | --- | --- |
| Result | ❌ failed<br>ASSERTION_FAILED: expected 219 to be greater than 1800 | ✅ passed |
| side chat before opening image | ![Base ace1963d61: side chat before opening image](base/results/side-chat-image-review-covers-window-an-image-opened-from-a-side-chat-71c1f812982e9932/attempt-1/screenshots/001-side-chat-before-opening-image.png) | ![Head a2acaa0ced: side chat before opening image](head/results/side-chat-image-review-covers-window-an-image-opened-from-a-side-chat-71c1f812982e9932/attempt-1/screenshots/001-side-chat-before-opening-image.png) |
| image review opened from side chat | ![Base ace1963d61: image review opened from side chat](base/results/side-chat-image-review-covers-window-an-image-opened-from-a-side-chat-71c1f812982e9932/attempt-1/screenshots/002-image-review-opened-from-side-chat.png) | ![Head a2acaa0ced: image review opened from side chat](head/results/side-chat-image-review-covers-window-an-image-opened-from-a-side-chat-71c1f812982e9932/attempt-1/screenshots/002-image-review-opened-from-side-chat.png) |
| side chat after closing image | ![Base ace1963d61: side chat after closing image](base/results/side-chat-image-review-covers-window-an-image-opened-from-a-side-chat-71c1f812982e9932/attempt-1/screenshots/003-side-chat-after-closing-image.png) | ![Head a2acaa0ced: side chat after closing image](head/results/side-chat-image-review-covers-window-an-image-opened-from-a-side-chat-71c1f812982e9932/attempt-1/screenshots/003-side-chat-after-closing-image.png) |
| failure | ![Base ace1963d61: failure](base/results/side-chat-image-review-covers-window-an-image-opened-from-a-side-chat-71c1f812982e9932/attempt-1/screenshots/004-failure.png) |  |
