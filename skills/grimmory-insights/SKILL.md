---
name: grimmory-insights
description: "Use when a request is about reading statistics, reading time, streaks, average ratings, what to read next, similar books, progress in series, stored reviews, or the highlights, notes and bookmarks from Grimmory's reader."
---

# Statistics, recommendations and the notebook in Grimmory

If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; grimmory_get_sign_in_status shows the account's permissions.

## Statistics

- **How much and when, in a period:** grimmory_get_reading_activity. Give the user's `timeZone` when you know it. Reading time counts only Grimmory's web reader and apps that send their sessions, not a Kobo or KOReader: say so when it looks too low.
- **Which books were finished in a period:** grimmory_list_books with sort "dateFinished", dir "desc".
- **Books per status or rating, and the average rating:** grimmory_get_stats. It has no average: work it out from the number of books per rating. Ratings go from 1 to 10; halve them for stars.
- **What the library holds:** grimmory_get_library_stats for overviews and top 10 lists, grimmory_list_facets for the number of books of every author, genre or other value.

## What to read next

- **In a series:** grimmory_list_series with `name` gives the title to read next. It skips a book that is being read now; grimmory_get_series shows that one. For all series that were begun, use `state: "in-progress"`.
- **Anything else:** grimmory_get_similar_books works from one book, not from the user's taste. Start from books they rated highly or finished recently (grimmory_list_books, sort "personalRating" or "dateFinished", dir "desc"), leave out results that are already READ, and say which book each suggestion comes from.

## Notes, highlights and reviews

- **"My notes" are in two places:** grimmory_get_notebook has those made in Grimmory's reader, grimmory_list_notes the book notes. Read both, and leave out `types` in the notebook: a note written on a highlight counts as HIGHLIGHT, so `types: ["NOTE"]` misses it.
- **Reviews are other people's,** which Grimmory stored from Goodreads, Amazon and others: grimmory_list_reviews. grimmory_refresh_reviews replaces them with new ones, and grimmory_delete_review and grimmory_delete_all_book_reviews delete them. The user's own opinion is the rating and the book notes.
