---
name: grimmory-metadata
description: "Use when a request is about book metadata or book files in Grimmory: looking up an ISBN, correcting or fetching metadata, merging, splitting or deleting genres, tags, series or publishers, covers, locked fields, sidecar files, ComicInfo, or moving and renaming book files."
---

# Book metadata and files in Grimmory

If a tool named here is missing from your tool list, it is turned off in the server, was not allowed at the sign-in, or needs a permission that the Grimmory account lacks. Tell the user so instead of working around it; grimmory_get_sign_in_status shows the account's permissions.

## Which tool

- **One book:** grimmory_update_book_metadata. **The same values on several books:** grimmory_bulk_edit_metadata.
- **A value on every book that has it,** such as a genre, tag, series, publisher or author: grimmory_consolidate_metadata merges, renames or splits it, grimmory_delete_metadata_values removes it. Genres are called `categories` there and in grimmory_update_book_metadata, but `genres` in grimmory_bulk_edit_metadata.
- **What the providers know about one book:** grimmory_prospective_metadata. Show it to the user, then apply it with grimmory_update_book_metadata: its fields as `metadata`, its thumbnailUrl as `coverUrl`, and `onlyEmpty: true` to fill only the gaps.
- **The same for many books:** grimmory_start_metadata_fetch, then grimmory_get_metadata_fetch to show the user what would change, then grimmory_review_metadata_fetch to apply or reject it. grimmory_cancel_metadata_fetch stops a fetch.
- **An ISBN:** grimmory_lookup_isbn, or grimmory_batch_isbn_lookup for up to 10. "No provider found metadata" is also the answer when every provider is off, so look at grimmory_list_metadata_providers before you say that nobody knows the book.
- **Covers:** grimmory_set_cover for one book, grimmory_regenerate_covers for many.
- **What the file itself says:** grimmory_get_file_metadata, and grimmory_get_comic_info for comics.
- **Sidecar files:** grimmory_get_sidecar_status compares one with Grimmory. grimmory_export_sidecar and grimmory_bulk_export_sidecar write them, grimmory_import_sidecar and grimmory_bulk_import_sidecar read them back over the metadata in Grimmory.
- **Match scores,** which say how complete each book's metadata is: grimmory_recalculate_match_scores.

## Previews take two turns

Some calls change nothing at first, but answer with a preview and a `confirm` token: merging and deleting values, moving files, sidecar files of a whole library, match scores, and most changes to more than 10 books. End your turn there, with the preview and a question to the user. Send the token in a later turn, once they have agreed. Their request is not that agreement: they made it before they could see which books and files change.

## Locked fields

- The edit tools refuse locked fields. Tell the user which field is locked, and unlock it with grimmory_toggle_field_locks or grimmory_toggle_all_locks only if they want the change; then lock it again.
- Merging and deleting values changes locked fields too.
- After a correction by hand, offer to lock the field, so that Grimmory's own fetches do not overwrite it.

## Book files

- **Move or rename files:** grimmory_move_files, by the naming pattern or into another library. It needs the permissions "Manage Library" and "Move/Organize Files". When it is missing, tell the user about these permissions, and do not change metadata to make Grimmory move the file.
- **A metadata change can move files too,** while Grimmory's setting "Auto-Move Files on Metadata Update" is on. Before you change a title, author, series, publisher, language, ISBN or date, grimmory_preview_file_moves shows where the files would go. Afterwards tell the user which files moved.
- **Refused because two files would meet at one path:** pass on the paths, and suggest values that tell the books apart, such as the year or edition.
- **A book has lost its file,** or the user wants to turn auto-move on or change a naming pattern: grimmory_find_path_collisions lists the books that share a file and those that would.
- **Refused for a .cbr or .cb7 comic:** Grimmory's setting "Write Metadata to CBX" would turn the file into a .cbz. The user can turn the setting off and ask again.
