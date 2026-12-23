---
name: grimmory-metadata
description: "ALWAYS use this skill when the user mentions ISBN, book metadata, covers, catalog management, field locking, sidecar files, ComicInfo, bulk edits, organizing book files, or metadata enrichment. Triggers on: ISBN lookup, update book metadata, fetch metadata for many books, review fetched metadata, change a cover, lock fields, export/import sidecars, batch operations, consolidate metadata, preview matches, delete metadata fields, move or rename book files."
---

# Grimmory Metadata Management

Book metadata operations - from individual ISBN lookups to bulk management and sidecar files.

## Available Tools

If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; grimmory_get_sign_in_status shows the account's permissions.

In Grimmory a lock stops only Grimmory's own automatic updates, not edits. grimmory_update_book_metadata and grimmory_bulk_edit_metadata refuse locked fields anyway; unlock a field only when the user asks for the change.

While Grimmory's setting "Auto-Move Files on Metadata Update" is on, grimmory_update_book_metadata, grimmory_bulk_edit_metadata, grimmory_review_metadata_fetch, grimmory_consolidate_metadata, grimmory_delete_metadata_values, grimmory_import_sidecar and grimmory_bulk_import_sidecar make Grimmory move and rename the book files to the library's naming pattern. Tell the user which files moved: grimmory_update_book_metadata, grimmory_bulk_edit_metadata, grimmory_review_metadata_fetch and grimmory_import_sidecar list them, grimmory_consolidate_metadata lists those of the books the account can see, and grimmory_delete_metadata_values and grimmory_bulk_import_sidecar only say that files moved. Grimmory replaces a file already at the new path, so two books that lead to the same path end up as one file; pass on any warning that books now share a file. These tools refuse a change that would move a file onto another book's file: pass the refusal on, with the paths it names, and suggest metadata that leads to different paths. When they answer with a preview because a new path differs from another file only in case or accent encoding, or because the paths could not be checked, show the user the preview and its note, and send the token only once the user agrees. Before a change to the title, subtitle, authors, series, publisher, language, ISBN or published date of books whose files may move, grimmory_preview_file_moves shows where their files would go and which books of the call would end up at one path; show the user any such path before going ahead. When a book has lost its file, or before the user turns auto-move on or changes a naming pattern, grimmory_find_path_collisions lists the books of a library that already point at one file and those whose files would meet at their next metadata change, with the values of the pattern they share; suggest telling those books apart, for example by year or edition. While "Write Metadata to CBX" is on, Grimmory rebuilds a .cbr or .cb7 comic as a .cbz file when it writes metadata into it, replacing any file of that name, so these tools then refuse when a book they change is a .cbr or .cb7 comic, and grimmory_bulk_import_sidecar refuses libraries that hold one; a .cbz comic is rewritten in place. A preview of grimmory_consolidate_metadata or grimmory_delete_metadata_values may note that comics in libraries the account cannot see were not checked: pass that note on before sending the token. Make a refused change in Grimmory itself, or turn the setting off first.

- **grimmory_list_metadata_providers** - The metadata providers, such as Amazon, Google or Open Library, and whether each is on
  - Any account may read it
  - A provider that is off finds nothing; grimmory_prospective_metadata takes providers by name

- **grimmory_lookup_isbn** - Look up book metadata by ISBN (ISBN-10 or ISBN-13)
  - Searches external metadata providers
  - Returns comprehensive book metadata

- **grimmory_batch_isbn_lookup** - Look up multiple ISBNs at once
  - Array of ISBNs (max 10)
  - Looks them up one after another, so it saves calls, not time

- **grimmory_update_book_metadata** - Update metadata fields for a book
  - Common fields: title, subtitle, description, publisher, publishedDate, isbn13, isbn10, language, pageCount, etc.
  - Also the provider IDs and ratings, such as goodreadsId and goodreadsRating
  - Only the fields given change; list fields to empty in `clear`
  - To apply a result of grimmory_prospective_metadata, pass its fields in `metadata` and its thumbnailUrl as `coverUrl`; with `onlyEmpty: true` only the fields the book lacks are set, and the answer names the others
  - `coverUrl` refuses a locked cover; a book whose main file is an audiobook gets it as its audiobook cover. The answer says whether Grimmory took the image and which file it also wrote it into
  - Refuses fields that are locked: nothing changes until you unlock them or leave them out

- **grimmory_bulk_edit_metadata** - Apply metadata changes to multiple books (DESTRUCTIVE)
  - Requires array of bookIds (max 50)
  - Fields: authors, publisher, language, seriesName, seriesTotal, publishedDate, genres, moods, tags, ageRating, contentRating
  - Overwrites existing values; mergeGenres, mergeMoods and mergeTags add to them instead
  - Refuses fields that are locked on any of the books
  - Use carefully for batch updates

- **grimmory_get_file_metadata** - Read the metadata embedded in the book file
  - For example the EPUB's own title and authors

- **grimmory_get_comic_info** - Get ComicInfo metadata for CBX books
  - Returns the ComicInfo.xml metadata if present
  - Common in CBZ/CBR/CB7 comic archives

- **grimmory_toggle_all_locks** - Lock/unlock every metadata field of the given books
  - Requires array of bookIds (max 50)
  - locked: true to lock all, false to unlock all
  - Refuses IDs that do not exist or that the account cannot see

- **grimmory_toggle_field_locks** - Lock/unlock specific fields
  - Requires bookIds (max 50), fields and locked (true or false)
  - Fields are lock names such as titleLocked and authorsLocked
  - Granular control over which fields can be edited
  - Refuses IDs that do not exist or that the account cannot see

- **grimmory_get_lock_fields** - List the lock names grimmory_toggle_field_locks accepts
  - A book's current locks are the *Locked flags in grimmory_get_book

- **grimmory_recalculate_match_scores** - Recalculate metadata match scores
  - The score shows how complete each book's metadata is
  - Admin only; covers every book and can take a while

- **grimmory_consolidate_metadata** - Merge metadata values into one across all libraries, or split one into several (DESTRUCTIVE)
  - Requires metadataType (authors, categories, moods, tags, series, publishers or languages), valuesToMerge, and targetValue or targetValues
  - For example several spellings of a tag or an author; the merged values disappear
  - targetValues splits a value into several, for example the author "Robert Louis Stevenson & Lloyd Osbourne" into "Robert Louis Stevenson" and "Lloyd Osbourne"; only for authors, categories, moods and tags
  - Values match without regard to case or accents, so it can also fix the case of a value
  - A merged author moves to the end of each book's author list; a book that lists both names lists the target twice afterwards
  - Changes locked fields too
  - Writes the book files but not the sidecar files: run grimmory_bulk_export_sidecar afterwards

- **grimmory_delete_metadata_values** - Delete values from every book in every library (DESTRUCTIVE)
  - Requires metadataType and valuesToDelete, for example a tag nobody should have
  - Deleting a series also empties the series number and total of those books
  - Changes locked fields too
  - Writes the book files but not the sidecar files: run grimmory_bulk_export_sidecar afterwards
  - To clear fields of chosen books, use `clear` in grimmory_update_book_metadata or grimmory_bulk_edit_metadata instead

- **grimmory_prospective_metadata** - Ask metadata providers what they know about a book, without changing it
  - Optional providers, isbn, title and author to search with
  - Without isbn, title or author, searches by the book's own title, first author and ISBN

- **grimmory_set_cover** - Replace one book's cover: from a URL such as the thumbnailUrl of a provider result, from the cover inside the book's file, or generated from the title and authors
  - A book with audio files also has an audiobook cover; `audiobook: true` sets it, and it is the default for a book with only audio files
  - Refuses a locked cover
  - Depending on Grimmory's settings, a cover from a URL or a generated one is also written into the book's EPUB, PDF or audio file, replacing the cover inside it; never into comics. Tell the user which file, as the answer says

- **grimmory_regenerate_covers** - Replace the covers of up to 500 books, or of a library's books, from their files or generated
  - Needs Bulk Regenerate Cover; Grimmory works in the background and skips locked covers
  - With more than 10 books, or a library, answers with a preview first: show it to the user and send the token only once they agree

- **grimmory_move_files** - Move the files of up to 50 books to their library's naming pattern now, as Grimmory's Organize Files does, or into another library or library folder (`targetLibraryId`, `targetFolderId`; grimmory_get_library lists the folders)
  - Needs Manage Library and Move/Organize Files
  - With `libraryId` instead of book IDs, it organizes a whole library: every book whose files are not where the pattern puts them, up to 500 a call; when more remain, make the same call again after these have moved. Books whose new paths cannot be told are left out and named
  - Grimmory moves the files whatever "Auto-Move Files on Metadata Update" says; without a target, each book stays in its folder
  - Always answers with a preview first: show the user where each file would go, with its note, and send the token only once they agree
  - Refuses a move onto another book's file; pass the refusal on with the paths it names
  - Afterwards lists the files that moved and the books Grimmory did not move; tell the user both

- **grimmory_start_metadata_fetch** - Ask the metadata providers about up to 500 books of one library, or a whole library, in the background
  - Needs Access Task Manager; more than one book, or a library, also Bulk Auto Fetch Metadata, and Bulk Custom Fetch Metadata when the library's fetch settings apply results without review
  - Always asks for review, so it changes no book: the results wait as proposals
  - Uses the providers and fields of the library's fetch settings, or the default ones; refuses when none of their providers is enabled, and books of several libraries
  - Grimmory runs one fetch at a time; the answer gives the job ID

- **grimmory_get_metadata_fetch** - A fetch job's progress and its proposals, 20 books a page
  - For each book, the fields whose fetched value differs from the book's value now, marking locked ones, and a fetched cover
  - Without jobId, the account's finished jobs that still have proposals; a running or stopped job is read by its ID
  - Show the user what would change before applying anything

- **grimmory_review_metadata_fetch** - Apply or reject proposals of a finished fetch job (DESTRUCTIVE)
  - accept: up to 50 proposals, each with `fields` (default: every field that differs and is not locked) and `onlyEmpty`; reject: proposal IDs
  - Refuses locked fields named in `fields`; leaves locked fields out otherwise
  - Checks every book first (comics, file moves); a refusal changes nothing. Then it updates one book at a time and says what it applied
  - With more than 10 books to change, answers with a preview first: show it to the user and send the token only once they agree

- **grimmory_cancel_metadata_fetch** - Stop a running fetch job
  - The books done keep their proposals for review

- **grimmory_get_sidecar** - Get sidecar metadata file content

- **grimmory_get_sidecar_status** - Check sidecar file sync status: IN_SYNC, OUTDATED, MISSING, CONFLICT or NOT_APPLICABLE

- **grimmory_export_sidecar** - Export sidecar for a specific book
  - Replaces the sidecar file that is there

- **grimmory_import_sidecar** - Import sidecar metadata for a book
  - Reads the sidecar file from disk and replaces the book's metadata with it; locked fields stay

- **grimmory_bulk_export_sidecar** - Export sidecars for all books in a library
  - Use for backups or migrations

- **grimmory_bulk_import_sidecar** - Import sidecars for all books in a library
  - Runs as one long job in Grimmory, which goes on even if the call is cancelled

## Common Use Cases

**ISBN Lookups:**
```
Look up ISBN 978-0-123456-78-9
Get metadata for these 5 ISBNs: [list]
```

**Metadata Updates:**
```
Update book 123's title to 'Corrected Title'
Change the publisher for book 456 to 'Penguin'
Update metadata for multiple books: set publisher to 'Vintage'
```

**Fetching for many books:**
```
Fetch metadata for the books of library 2 and show me what would change
Apply the fetched publishers, but only where the book has none
```

**Field Locking:**
```
Lock the title field so it doesn't get overwritten
Unlock all metadata fields of book 123
Which fields can I lock?
```

**Sidecar Management:**
```
Get the sidecar file for book 202
Export sidecars for all books in library 1
Import the sidecar file of book 303
```

**Organizing files:**
```
Move the files of books 12 and 15 to the naming pattern of their library
Move book 40 into library 3
Organize the files of library 2 after its naming pattern changed
```

**Bulk Operations:**
```
Merge the tags 'sci-fi' and 'SciFi' into 'Science Fiction'
Delete the 'subtitle' field from books [1, 2, 3]
Preview metadata matches for book 505
```

## Common Metadata Fields

Fields grimmory_update_book_metadata can set. Each has a lock named after it with "Locked" added, such as `titleLocked`:

- `title` - Book title
- `subtitle` - Subtitle
- `description` - Description/synopsis
- `authors` - Array of author names
- `publisher` - Publishing house
- `publishedDate` - Publication date (YYYY-MM-DD)
- `isbn13`, `isbn10` - ISBNs, without hyphens
- `language` - Language code (e.g., "en", "de")
- `pageCount` - Number of pages
- `categories` - Array of genres (called `genres` in grimmory_bulk_edit_metadata)
- `moods`, `tags` - Arrays of moods and tags
- `seriesName` - Series name
- `seriesNumber` - Position in series
- `seriesTotal` - Number of books in the series
- Also: `narrator`, `abridged`, `asin`, `ageRating`, `contentRating`

## Best Practices

- The ISBN lookups ignore hyphens and spaces
- Lock fields you've manually corrected to prevent overwrites
- Export sidecars before major metadata operations
- Use `grimmory_prospective_metadata` to compare provider data before editing a book by hand
- Test bulk operations on small batches first

## Response Formats

- **JSON** (default): Structured data
- **Markdown** (`response_format: "markdown"`): Formatted for display

## Important Notes

- ⚠️ **DESTRUCTIVE operations** cannot be undone
- Always check the books first (grimmory_get_book) before bulk operations: there is no preview or dry run
- Field locks protect data from accidental changes, except from grimmory_consolidate_metadata and grimmory_delete_metadata_values

## Related Skills

- **grimmory-library**: Find book IDs
- **grimmory-authors**: Author metadata
- **grimmory-insights**: Statistics after metadata updates
