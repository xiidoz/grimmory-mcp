/**
 * Grimmory's answers for the unit tests. Each factory starts from an answer that the integration tests recorded
 * from a real Grimmory (tests/fixtures/grimmory/, see recorded.ts) and takes overrides for the fields a test cares
 * about. The books are the public-domain works of the test set.
 */

import type {
  AuthorDetails,
  AuthorSummary,
  Book,
  BookNote,
  BookReview,
  BrowsePage,
  DuplicateGroup,
  FacetGroupsResponse,
  FacetLink,
  Library,
  MagicShelf,
  MetadataProviderStatus,
  NotebookEntry,
  PagedModel,
  Shelf,
} from "../../src/types.js";
import { recordedAnswer } from "./recorded.js";

/** The first item of a recorded list whose `key` is `value`. */
function pick<T>(items: T[], key: keyof T, value: unknown): T {
  const item = items.find((candidate) => candidate[key] === value);
  if (!item) throw new Error(`The recording has no item with ${String(key)} ${String(value)}.`);
  return item;
}

/** Pride and Prejudice, as Grimmory answers GET books/{id} to the admin. */
export function createBook(overrides: Partial<Book> = {}): Book {
  return { ...recordedAnswer<Book>("book"), ...overrides };
}

/** A comic book with this ID, stored in a file with this extension, such as cbz. */
export function createComic(id: number, extension: string): Book {
  const book = createBook({ id });
  return {
    ...book,
    primaryFile: { ...book.primaryFile, bookId: id, fileName: `Little Nemo ${id}.${extension}`, bookType: "CBX", extension },
  };
}

/** Northanger Abbey, as list endpoints return a book: with fewer fields than createBook. */
export function createListBook(overrides: Partial<Book> = {}): Book {
  const books = recordedAnswer<BrowsePage<Book>>("books-page").content;
  const book = books.find((candidate) => candidate.metadata?.title === "Northanger Abbey");
  if (!book) throw new Error("The recording books-page has no Northanger Abbey.");
  return { ...book, ...overrides };
}

/** A page of the browse endpoint (books/page). */
export function createBrowsePage<T>(content: T[], page: Partial<BrowsePage<T>["page"]> = {}): BrowsePage<T> {
  const recorded = recordedAnswer<BrowsePage<T>>("books-page");
  const size = page.size ?? 20;
  const totalElements = page.totalElements ?? content.length;
  return {
    ...recorded,
    content,
    page: {
      ...recorded.page,
      number: page.number ?? 0,
      size,
      totalElements,
      totalPages: page.totalPages ?? Math.ceil(totalElements / size),
    },
  };
}

/** The facets of the book list, as Grimmory answers GET books/facets to the reader. */
export function createFacets(): FacetGroupsResponse {
  return recordedAnswer<FacetGroupsResponse>("books-facets");
}

/**
 * The values of one facet, as Grimmory answers GET books/facets/{facet}: each value with its number of books, a value
 * the request selected with "self" among its relations. `range` adds the templated link of a number facet; `next`
 * the link to the next page.
 */
export function createFacetValues(
  key: string,
  values: { value: string; books: number; selected?: boolean }[],
  options: { range?: { min: number; max: number }; next?: boolean } = {},
): FacetGroupsResponse {
  const recorded = recordedAnswer<FacetGroupsResponse>("books-facet-series");
  const group = recorded.facets[0]!;
  const sample = group.links[0]!;
  const links: FacetLink[] = values.map(({ value, books, selected }) => ({
    ...sample,
    rel: selected ? ["self", "facet"] : "facet",
    title: value,
    value,
    properties: { numberOfItems: books },
  }));
  if (options.range) {
    links.unshift({ rel: "facet", href: sample.href, type: sample.type, templated: true, title: key, properties: options.range });
  }
  const self = recorded.links?.[0] ?? { rel: "self", href: "/api/v1/books/facets/series" };
  return {
    links: [self, ...(options.next ? [{ ...self, rel: "next" }] : [])],
    facets: [{ metadata: { ...group.metadata, key, title: key === group.metadata.key ? group.metadata.title : key }, links }],
  };
}

/** A page of Spring's other kind, such as notebook. */
export function createPagedModel<T>(content: T[], page: Partial<PagedModel<T>["page"]> = {}): PagedModel<T> {
  const recorded = recordedAnswer<PagedModel<T>>("notebook");
  const size = page.size ?? 20;
  const totalElements = page.totalElements ?? content.length;
  return {
    ...recorded,
    content,
    page: {
      ...recorded.page,
      number: page.number ?? 0,
      size,
      totalElements,
      totalPages: page.totalPages ?? Math.ceil(totalElements / size),
    },
  };
}

/** The library Reading. */
export function createLibrary(overrides: Partial<Library> = {}): Library {
  return { ...pick(recordedAnswer<Library[]>("libraries"), "name", "Reading"), ...overrides };
}

/** Whether the folders of each library can be reached, by library ID. */
export function createLibraryHealth(): Record<string, boolean> {
  return recordedAnswer<Record<string, boolean>>("libraries-health");
}

/** The books of the library Reading per format. */
export function createFormatCounts(): Record<string, number> {
  return recordedAnswer<Record<string, number>>("library-format-counts");
}

/** Grimmory's metadata providers, as a fresh instance has them. */
export function createMetadataProviders(): MetadataProviderStatus[] {
  return recordedAnswer<MetadataProviderStatus[]>("metadata-providers");
}

/** The possible duplicates in the library Workbench: its three Little Nemo files. */
export function createDuplicateGroups(): DuplicateGroup[] {
  return recordedAnswer<DuplicateGroup[]>("books-duplicates");
}

/** The reader's Favorites. */
export function createShelf(overrides: Partial<Shelf> = {}): Shelf {
  return { ...pick(recordedAnswer<Shelf[]>("shelves"), "name", "Favorites"), ...overrides };
}

/** The magic shelves the reader sees: "Short reads" of its own and the librarian's public "Detective stories". */
export function createMagicShelves(): MagicShelf[] {
  return recordedAnswer<MagicShelf[]>("magic-shelves");
}

/** Jane Austen, with no description: the seed matches no author. */
export function createAuthorDetails(overrides: Partial<AuthorDetails> = {}): AuthorDetails {
  return { ...recordedAnswer<AuthorDetails>("author"), ...overrides };
}

/** Jane Austen, as the list of authors gives her. */
export function createAuthorSummary(overrides: Partial<AuthorSummary> = {}): AuthorSummary {
  const authors = recordedAnswer<PagedModel<AuthorSummary>>("authors-page").content;
  return { ...pick(authors, "name", "Jane Austen"), ...overrides };
}

/** The reader's note on Pride and Prejudice. */
export function createNote(overrides: Partial<BookNote> = {}): BookNote {
  return { ...recordedAnswer<BookNote[]>("notes")[0]!, ...overrides };
}

/** A review of The Hound of the Baskervilles. */
export function createReview(overrides: Partial<BookReview> = {}): BookReview {
  return { ...recordedAnswer<BookReview[]>("reviews")[0]!, ...overrides };
}

/** The reader's highlight in Pride and Prejudice. */
export function createNotebookEntry(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
  return { ...pick(recordedAnswer<PagedModel<NotebookEntry>>("notebook").content, "type", "HIGHLIGHT"), ...overrides };
}
