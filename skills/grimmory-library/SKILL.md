---
name: grimmory-library
description: "Use when a request is about finding or counting books in Grimmory, such as the books by an author, in a genre or not read yet, or about its libraries, shelves and magic shelves, duplicate books, or missing volumes of a series."
---

# Finding books in Grimmory

If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; grimmory_get_sign_in_status shows the account's permissions.

## Which tool

- **A book the user names:** grimmory_list_books with `search`, then its ID in the other tools. grimmory_get_book has the full record, grimmory_get_books up to 100 known IDs at once.
- **A search finds nothing:** titles and names may be stored in another spelling or script, such as Лев Толстой for Leo Tolstoy. Search for those too, and look through the authors (grimmory_list_facets with facet "author") before you say that there is no such book.
- **Books with certain properties:** grimmory_list_books with `facets`, such as "genre:Fantasy" or "-read_status:READ". grimmory_list_facets names the facets and their values.
- **How many:** grimmory_list_facets counts the books per value, also within a library or selection, so there is no need to page through them.
- **Not started yet:** the read status UNREAD and also UNSET, which is every book that never got a status.
- **A series:** grimmory_get_series gives the missing numbers up to the series total. When no total is stored, it can only go up to the highest number there is: say then that later volumes may exist.
- **Shelves:** grimmory_list_shelves, then grimmory_get_shelf_books, with `magicShelfId` for a magic shelf.
- **Duplicates:** grimmory_find_duplicates, one library a call. It compares folders and file names only when `matches` names them. Show the groups and let the user decide; no tool here deletes books.

For a complete list, ask for 100 books a page and go on while `hasNext` is true.
