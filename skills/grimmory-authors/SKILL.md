---
name: grimmory-authors
description: Use for managing authors in Grimmory - search authors, update information, match with metadata providers, manage photos, and organize author metadata. Trigger when the user mentions authors, wants to find author information, update author details, search for author photos, or match authors with external metadata sources (Grimmory matches authors with Audible).
---

# Grimmory Author Management

Manage authors in Grimmory: search, update, match with author data from Audible, and manage photos.

## Available Tools

If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; grimmory_get_sign_in_status shows the account's permissions.

### Author Discovery

- **grimmory_list_authors** - List authors with pagination and search

- **grimmory_get_author** - Get detailed information about an author

- **grimmory_find_author_by_name** - Find an author by exact name (case is ignored). For part of a name, use grimmory_list_authors with search.

- **grimmory_get_book_authors** - Get the names of a book's authors
### Author Updates

- **grimmory_update_author** - Update author name, description and ASIN. Renaming changes the author of every linked book. Book files keep the old name until a book's metadata is written again; while Grimmory's "Auto-Move Files on Metadata Update" is on, they then move to the new name's folder.

- **grimmory_delete_authors** - Delete one or more authors (DESTRUCTIVE). This also removes them from every book they are linked to. To fold a duplicate into the right author, use grimmory_consolidate_metadata (metadataType "authors", see **grimmory-metadata**) instead.

### Metadata Matching

Matching replaces the author's description, ASIN and photo, except fields that are locked.

- **grimmory_search_author_metadata** - Search Audible (through Audnexus) for author data; returns candidates with their ASIN

- **grimmory_match_author** - Manually link an author to an Audible author ASIN from grimmory_search_author_metadata

- **grimmory_quick_match_author** - Search Audible for the author's name and apply the first result; it can be the wrong person

- **grimmory_auto_match_authors** - Auto-match the given authors (authorIds, at most 25 per call) with their first Audible result. To match all unmatched authors, list authors first and take those without an ASIN.

- **grimmory_unmatch_authors** - Remove the matched Audible data: ASIN, description and photo (use when match is incorrect)

### Author Photos

- **grimmory_search_author_photos** - Search the web for author photos (DuckDuckGo image search, through Grimmory); returns image URLs

- **grimmory_set_author_photo_url** - Set author photo via URL. Refused when the photo is locked.

## Common Use Cases

### Finding Authors
```
"List all authors in my library"
"Find authors matching 'Asimov'"
"Who are the authors of book 123?"
"Show me details for author 456"
```

### Managing Author Info
```
"Update author 789's description with a biography"
"Correct the name for author 101 - it should be 'J.R.R. Tolkien'"
"Delete author 202 - it's a duplicate"
```

### Metadata Matching
```
"Search for metadata for author 303"
"Match author 404 to Audible ASIN B00ABC1234"
"Auto-match all unmatched authors"
"This author is matched to the wrong person - unmatch them"
"Quick match author 505"
```

### Photo Management
```
"Search for photos of author 606"
"Set the photo for author 707 to this URL"
"Find a better photo for Isaac Asimov"
```

## Metadata Providers

- **Audible** (through Audnexus) - the source for author matching. The region input picks the Audible store: "us" (default), "uk", "de", "fr" and others; grimmory_auto_match_authors always uses "us"
- **DuckDuckGo image search** - used by grimmory_search_author_photos
- Google Books, Open Library, Goodreads and Comic Vine are book metadata providers (see **grimmory-metadata**), not author sources

## Best Practices

### Author Matching
1. Search metadata first to see available options
2. Use quick_match for clear cases
3. Use manual match when you know the exact ASIN
4. Unmatch if the automatic match is wrong
5. Run auto-match periodically for new authors, at most 25 per call

### Name Consistency
- Use consistent naming (e.g., "J.R.R. Tolkien" vs "Tolkien, J.R.R.")
- Include full names when known
- Update descriptions with brief biographies

### Photo Guidelines
- Prefer provider photos for consistency
- Grimmory downloads the image when the tool runs, so the URL must be reachable from the Grimmory server
- Use photos that clearly show the author's face
- Respect copyright when using custom URLs

## Response Formats

- **JSON** (default): Structured data
- **Markdown** (response_format: "markdown"): Formatted for display

## Related Skills

- Use **grimmory-library** to find book IDs
- Use **grimmory-metadata** for book-level metadata operations
