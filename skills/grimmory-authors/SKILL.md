---
name: grimmory-authors
description: "Use when a request is about the authors in Grimmory: finding or renaming an author, one author under several spellings, an author entry that names two people, author descriptions and photos, or matching authors with Audible."
---

# Authors in Grimmory

If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; grimmory_get_sign_in_status shows the account's permissions.

## Which tool

- **Find authors and count their books:** grimmory_list_authors, with a part of the name in `search`. grimmory_get_author shows one author's description, ASIN and locks. When nothing is found, the name may be stored in another spelling or script, such as Лев Толстой for Leo Tolstoy: search for that too before you say that there is no such author.
- **One author under several spellings, or an entry that names two people:** grimmory_consolidate_metadata with `metadataType: "authors"`. Unless the user names the spelling to keep, propose "Jane Austen" rather than "Austen, Jane". grimmory_update_author cannot merge two authors, and grimmory_delete_authors takes the author off their books.
- **Rename an author, or change the description or ASIN:** grimmory_update_author.
- **Description, ASIN and photo from Audible:** grimmory_search_author_metadata, then grimmory_match_author with the ASIN of the right candidate. Audible is the only source for authors; the book providers know none.
- **Many authors at once:** grimmory_auto_match_authors, 25 a call, for the authors without an ASIN. Like grimmory_quick_match_author, it takes Audible's first result, which can be another person of that name: compare the result with the author's books, and name the doubtful ones to the user.
- **Undo a wrong match:** grimmory_unmatch_authors. It also deletes a description or photo that did not come from Audible.
- **Another photo:** grimmory_search_author_photos, then grimmory_set_author_photo_url with the one the user chose. Grimmory downloads the image itself, so its server must reach the address.

## Merging takes two turns

The first call of grimmory_consolidate_metadata changes nothing: it answers with a preview and a `confirm` token. End your turn there, with the preview and a question to the user. Send the token in a later turn, once they have agreed. Their request to clean up is not that agreement: they made it before they could see which books change and which spelling stays. The same goes for every other tool that answers with a preview.
