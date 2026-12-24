---
name: grimmory-reading
description: "Use when the user reports on their reading or wants it recorded in Grimmory: started, finished, paused or gave up a book, reading it again, the page or percentage they are at, a rating in stars or points, or a note on a book."
---

# Recording reading in Grimmory

If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; grimmory_get_sign_in_status shows the account's permissions.

"I've finished it, 4 stars" is two changes: the status READ and the rating 8.

## Status and progress

- **Finished:** grimmory_update_read_status with READ. The finish date becomes today, and no tool sets another one: say so when the user finished earlier.
- **Reading it again:** RE_READING. Every status except READ clears the finish date, and no tool can put it back, so give the user the old one (`dateFinished` in grimmory_list_books) in your answer.
- **Other words for a status:** "taking a break" is PAUSED, "gave up" or "DNF" ABANDONED, "read parts of it" PARTIALLY_READ, "not for me" before starting WONT_READ. UNSET removes the status.
- **A page:** grimmory_update_progress takes percent, so page 90 of 360 is 25. When the user does not say how many pages there are, take `pageCount` from grimmory_get_book and name it in your answer, since editions differ.
- **Progress sets the status itself,** so it needs no second call: READ from 99.5% on, and READING below that, also for a book that was READ.

## Ratings

grimmory_update_rating takes whole numbers from 1 to 10. Grimmory shows them as ten stars on the book page, and as five stars with halves in its statistics.

- "8/10" is 8.
- Stars are out of five unless the user says otherwise: "5 stars", "4 out of 5" and "3.5 stars" are 10, 8 and 7.
- More than 5 stars, such as "7 stars", are out of ten: 7.
- No tool removes a rating; the user can do that in Grimmory. Do not set another rating instead.

## Notes

- **Book notes** are about the whole book: grimmory_create_note, grimmory_list_notes and grimmory_delete_note. They have no field for a page, so put a page or chapter into the title.
- **Notes and highlights made in Grimmory's reader** are elsewhere, in grimmory_get_notebook. For "my notes on this book", read both, and leave out `types` in the notebook: a note written on a highlight counts as HIGHLIGHT, so `types: ["NOTE"]` misses it.
