---
name: grimmory-library
description: "Use for interacting with Grimmory book libraries. Trigger on: library management, shelf browsing, book discovery, searching collections, listing books, pagination, filtering."
---

# Grimmory Library Management

## Available Tools

If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; grimmory_get_sign_in_status shows the account's permissions.

### Library Management
- **grimmory_list_libraries** - List all libraries
  - No paging: returns every library this account can see
  - Returns library IDs, names and folders, and whether the folders can be reached, as Grimmory checks every 30 seconds
- **grimmory_get_library** - Get library details
  - Requires libraryId
  - Returns name, folders, allowed formats, settings and the books per format; a book with files in several formats counts in each
- **grimmory_find_duplicates** - Find possible duplicates in a library (needs Manage Library)
  - Requires libraryId; matches picks how: "isbn", "external_id", "title_author", "directory", "filename" (default the first three, as Grimmory's web app)
  - Returns groups of books, each with the match that found it and the book Grimmory suggests keeping; a book is in one group at most, that of the first match that finds it
  - Changes nothing: show the groups and let the user decide what to do with them

### Shelf Management
- **grimmory_list_shelves** - List your shelves and other users' public shelves
  - No filter or paging: returns every shelf at once
  - Returns shelf IDs, names and book counts
  - Shelves belong to an account, not to a library
  - Also the place for shelf details: there is no separate tool for one shelf
  - Lists apart the magic shelves, your own and the public ones: each holds the books that match its rules, such as "pageCount less than 10", and has an ID of its own
- **grimmory_get_shelf_books** - Get books in a shelf
  - Requires shelfId, or magicShelfId for a magic shelf
  - Pagination and sorting support
  - Lists only books in libraries this account can see, so a shared shelf may show fewer books than its count

### Book Discovery
- **grimmory_list_books** - List books with filtering
  - Filter by libraryId, search by keyword
  - Select by facets, each "key:value": "author:Jane Austen", "genre:Fantasy", "read_status:READ", "page_count:100..300". Of several values of one key a book needs one, of different keys all; "+genre:Fantasy" requires a value as well, "-read_status:READ" leaves out the books with it
  - collapseSeries: true lists each series as one item, its book with the lowest number, with the IDs of the series' books
  - Pagination (max 100 items per page)
  - Sorting by various fields
  - Returns a short summary per book with its ID
- **grimmory_list_facets** - The facets of the book list and their values
  - Takes the same libraryId, search and facets as grimmory_list_books
  - Without facet: which facets the books have values for
  - With facet: its values with their numbers of books, such as every genre, author, series or read status; valueSearch finds values of the name facets by text
  - The values of library and shelf are IDs; read_status and personal_rating are the account's own
- **grimmory_get_series** - The books of a series in the order of their numbers
  - Requires the series name, in any case; libraryId keeps to one library
  - Returns the total that the series' first book gives, the numbers missing up to the total or the highest number, and the numbers that several books share, such as two formats of one volume
  - Books without a number come last
- **grimmory_get_book** - Get book details
  - Requires bookId
  - Returns: metadata (title, subtitle, description, authors, series, genres, tags and more), files, reading status, progress, personal rating (1-10) and shelves
- **grimmory_get_books** - Get up to 100 books by ID in one request
  - Returns each as grimmory_list_books summarises it, in the order given, and names the IDs that do not exist or that this account cannot see
  - Use it for a known set of IDs, such as those of a series or a duplicate group, rather than one grimmory_get_book call each

## Common Use Cases

### Exploring Your Collection
```
"Show me all my libraries"
"List my shelves"
"What books are in my 'Favorites' shelf?"
```

### Finding Books
```
"Search for books by Isaac Asimov"
"List all books in the Science Fiction library"
"Show me books I've added recently"
"Which unread fantasy books do I have?"
"Which genres do I have the most books in?"
"Which Discworld books am I missing?"
"Do I have any books twice in my main library?"
"What is on my magic shelf 'Short reads'?"
```

### Book Details
```
"Get details for book 123"
"Tell me about 'Dune'"
"What metadata does my copy of 1984 have?"
```

## Response Formats

All tools support dual formats:
- **JSON** (default): Structured data
- **Markdown** (response_format: "markdown"): Human-readable output

Use markdown for conversational responses.

## Pagination Best Practices

- Paged tools: grimmory_list_books and grimmory_get_shelf_books, and grimmory_list_facets for the values of the name facets such as author or genre. grimmory_list_libraries, grimmory_list_shelves and grimmory_get_series return everything at once
- Default page size: 20, max: 100
- Page numbers start at 0
- Check if more results exist: `hasNext` in JSON, the page line in markdown
- Common sort keys: title (default), addedOn, authorName, seriesName, publishedDate, personalRating, lastReadTime, dateFinished; dir is "asc" (default) or "desc"

## Working with IDs

- Book, library, and shelf IDs are positive whole numbers, such as 42 (never UUIDs); a magic shelf's ID is of its own, apart from the shelves'
- Obtain IDs from list operations
- When users mention books by name, search first then use the ID
