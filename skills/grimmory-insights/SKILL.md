---
name: grimmory-insights
description: "ALWAYS use this skill when the user mentions reading statistics, book recommendations, reviews, or their reading notebook. Triggers on: library stats, reading analytics, book suggestions, similar books, what to read next, series progress, review management, external reviews, notebook entries, highlights, bookmarks, books with notes, reading history, rating distributions, reading habits."
---

# Grimmory Insights & Recommendations

Access reading analytics, recommendations of similar books, reviews, and your reading notebook with all notes and highlights.

## Available Tools

If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; grimmory_get_sign_in_status shows the account's permissions.

### Statistics

- **grimmory_get_stats** - Get your reading statistics
  - Returns by default: books per read status, books per personal rating (1-10), and the progress at which unfinished books were left
  - `statistics` asks for others: "length" and "decade" (average rating by page count or publication decade), "outside" (your ratings against those of Goodreads, Amazon and others), "profile" (Reading DNA and Reading Habits scores)
  - Takes libraryId, search and facets, as grimmory_list_books does, to count only those books
  - Has no dates: for a period such as "this year", use grimmory_get_reading_activity
  - Has no average rating: work it out from the rating rows (divide by 2 for stars)
  - Needs the "View User Reading Statistics" permission or admin
- **grimmory_get_reading_activity** - Get how much you read in a period, and when
  - `period`: "all", a year "2026", a month "2026-12" or an ISO week "2026-W52"; the current year by default
  - Returns: reading time in all, per weekday and per hour; except for a week, also books added and finished, pages finished, change of the backlog and days with reading
  - A year or all time adds the streaks; a year the days it took to finish the books; all time the reading time per genre; a month the sessions per day; a week its single sessions
  - `timeZone` such as "Europe/Berlin" sets where days begin; give the user's zone when you know it and the answer names another
  - Reading time counts only sessions in Grimmory's web reader and from apps that send them, not reading on a Kobo or KOReader: say so when it looks too low
  - For the finished books themselves, use grimmory_list_books (sort "dateFinished", dir "desc")
  - Takes libraryId, search and facets, as grimmory_list_books does
  - Needs the "View User Reading Statistics" permission or admin
- **grimmory_list_series** - List your progress in each series, 50 series per page
  - Returns per series: its state, its books, how many are read, the share read, your average rating and the title to read next
  - The first page adds the totals of completed, in-progress and not-started series and the average share read, of all series whatever name and state ask for
  - `name` finds series by part of their name; `state` is "in-progress", "paused", "not-started", "completed" or "abandoned"; `sort` is "progress" (default), "rating", "books" or "name"
  - The title to read next is never a book being read now; for that one, and for missing numbers, use grimmory_get_series
  - Takes libraryId, search and facets, as grimmory_list_books does
  - Needs the "View User Reading Statistics" permission or admin
- **grimmory_get_library_stats** - Get what the library holds
  - Returns: books per format, language, metadata score, page count and publication decade, and the top 10 authors, genres and series
  - `top` chooses the lists: author, genre, series, publisher, tag, mood; `by` ranks them by "books" (default), "read" or "rating"
  - Takes libraryId, search and facets, as grimmory_list_books does
  - Needs the "View Library Statistics" permission or admin

### Recommendations

- **grimmory_get_similar_books** - Get books from the library that Grimmory finds similar to one book
  - Requires bookId; limit 1-25 (default 10)
  - Works from one book, not from your reading history or ratings
  - For "what should I read next?", pick a book the user rated highly or finished recently (grimmory_list_books, sort "personalRating" or "dateFinished", dir "desc"), then skip results already READ
  - To go on with a series instead, use grimmory_list_series with state "in-progress"
  - grimmory_get_recommendations is an old name for this tool and will be removed; use grimmory_get_similar_books

### Reviews Management

These are reviews Grimmory stored from metadata providers such as Goodreads or Amazon, not your own.

- **grimmory_list_reviews** - List reviews for a specific book (requires bookId; no paging)
- **grimmory_refresh_reviews** - Delete the stored reviews and download them again from external sources (Goodreads, etc.)
- **grimmory_delete_review** - Delete a specific review by ID
- **grimmory_delete_all_book_reviews** - Delete all reviews for a book

### Notebook

- **grimmory_get_notebook** - Get your highlights, notes and bookmarks made in Grimmory's reader, newest first
  - Optional bookId, types (HIGHLIGHT, NOTE, BOOKMARK), search and pagination
  - No library filter
  - Book notes from grimmory_create_note are not included; use grimmory_list_notes

## Common Use Cases

### Statistics & Analytics
```
"Show me my library statistics"
"How many books have I read this year?"
"When do I read most, and what is my longest streak?"
"Which series have I started but not finished?"
"What's my average rating?"
"How many books am I currently reading?"
"Show me a breakdown by read status"
```

### Recommendations
```
"Recommend me a book based on my reading history"
"What should I read next?"
"Show me recommendations"
"Get book suggestions similar to what I've enjoyed"
"Find books similar to 'Dune'"
```

### Reviews
```
"Show me reviews for book 123"
"Refresh the reviews for 'Dune'"
"Delete review 456"
"Get the latest reviews from Goodreads for book 789"
```

### Notebook
```
"Show me my notebook"
"Which books have I taken notes on?"
"List all books with highlights"
"Search my notebook for 'philosophy'"
"Show my highlights from 'Dune'"
```

## Read Status Values

- **UNREAD**: Haven't started
- **READING**: Currently active
- **READ**: Completed
- **RE_READING**: Reading again
- **PARTIALLY_READ**: Started but stopped
- **PAUSED**: Intentionally on hold
- **ABANDONED**: DNF (Did Not Finish)
- **WONT_READ**: Decided against

## Response Format

All tools support JSON (default) or Markdown via `response_format: "markdown"`.

## Related Skills

- Use **grimmory-library** to navigate to recommended books
- Use **grimmory-reading** to update ratings and manage notes
