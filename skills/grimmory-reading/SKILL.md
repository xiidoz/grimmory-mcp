---
name: grimmory-reading
description: Use when the user mentions reading progress, book ratings, reading status, taking notes, or tracking their reading journey in Grimmory. Triggers on phrases like currently reading, mark as read, update progress percentage, personal ratings (1-10) and star ratings, book notes, create or delete notes, annotations, reading status changes (UNREAD, READING, READ, ABANDONED, PAUSED), page numbers, highlights.
---

# Grimmory Reading

Track what you're reading, how much you've read, and what you think of books.

## Available Tools

If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; grimmory_get_sign_in_status shows the account's permissions.

- **grimmory_update_read_status** - Change a book's status
  - Status options:
    - `UNREAD` - Not started
    - `READING` - Currently reading
    - `RE_READING` - Reading again
    - `READ` - Finished
    - `PARTIALLY_READ` - Started but paused
    - `PAUSED` - Intentionally paused
    - `WONT_READ` - Decided not to read
    - `ABANDONED` - Started but won't finish
    - `UNSET` - Clear status
  - Requires bookId
  - READ sets the finish date to now; any other status clears it
- **grimmory_update_rating** - Set your personal rating, a whole number from 1 to 10
  - Requires bookId and rating
  - See Ratings below for turning stars into this scale
- **grimmory_update_progress** - Update reading progress (0-100)
  - Progress range: 0-100
  - Requires bookId
  - Grimmory sets the status from it: 99.5% or more sets READ, more than 0.1% sets READING (also over READ)
  - Clears the stored reading position (page or chapter) in Grimmory's reader

### Notes Management

These are book notes: a title and text on the whole book. Notes and highlights made in Grimmory's reader are not among them; they are in grimmory_get_notebook (see **grimmory-insights**).

- **grimmory_list_notes** - View notes for a book
  - Requires bookId; no paging
- **grimmory_create_note** - Create a note for a book
  - Requires bookId and content
  - Optional title
  - No page field: put a page or chapter in the title or text
- **grimmory_delete_note** - Delete a note permanently
  - Requires only noteId (from grimmory_list_notes)
## Examples

### Tracking Reading
```
"Mark 'Dune' as currently reading"
"Update my progress on book 123 to 45%"
"I've finished 'The Hobbit', mark it as read and give it 5 stars"
```

### Managing Ratings
```
"Rate book 456 as 4 stars"
"What's my rating for 'Pride and Prejudice'?"
"Update the rating for my current book to 3 stars"
```

### Taking Notes
```
"Add a note to book 789: 'The protagonist's choice here is interesting'"
"Create a note on page 100 of my current book about the plot twist"
"Show me all notes for '1984'"
"Delete note 5 from book 123"
```

### Reading Workflow
```
"Start reading 'The Martian' - set to reading and progress to 0%"
"I'm on page 150 of 300, update my progress"
"Just finished chapter 5, add a note about the main character"
```

## Reading Status Meanings

- **UNREAD**: Default state, haven't started
- **READING**: Actively reading now
- **RE_READING**: Reading a book you've read before
- **READ**: Completed the book
- **PARTIALLY_READ**: Started but stopped (ambiguous)
- **PAUSED**: Intentionally taking a break
- **WONT_READ**: Decided it's not for you (without starting)
- **ABANDONED**: Started but decided not to finish (DNF - Did Not Finish)
- **UNSET**: Clear any status

## Best Practices

### Progress Tracking
- Update progress periodically (e.g., every chapter or 10%)
- Set progress to 100 when finished; Grimmory then marks the book READ itself
### Taking Good Notes
- Note quotes you want to remember
- Record questions or predictions
- Summarize chapters for complex books

### Ratings
Grimmory rates from 1 to 10, in whole numbers. Its book page sets the rating with ten stars, one point each; its reading statistics and series pages show the same rating as five stars with half stars (8 shows as 4 stars).
- "8/10" or "8 out of 10": rating 8
- Stars are out of five unless the user says otherwise: "5 stars", "4 out of 5" and "3.5 stars" become 10, 8 and 7
- More than 5 stars ("give it 7 stars") means the ten-star scale: rating 7
- This server cannot clear a rating; do that in Grimmory

### Rating Guidelines
- 9-10 (4.5-5 stars): Exceptional, would recommend to everyone
- 7-8 (3.5-4 stars): Very good, minor issues
- 5-6 (2.5-3 stars): Good, but forgettable or flawed
- 3-4 (1.5-2 stars): Poor, significant problems
- 1-2 (0.5-1 star): Terrible, couldn't finish or hated it

All tools support JSON (default) and Markdown (response_format: "markdown") output.

## Related Skills

- Use **grimmory-library** to find book IDs
- Use **grimmory-insights** to see reading statistics and the highlights and notes made in Grimmory's reader
- Use **grimmory-metadata** to update book metadata
