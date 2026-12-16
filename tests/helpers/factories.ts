/**
 * Response fixtures shaped like Grimmory v3.6.0's JSON (see src/types.ts for
 * the DTOs they follow). Every factory takes overrides for the fields a test
 * cares about. The books are public-domain works.
 */

import type {
  AuthorDetails,
  AuthorSummary,
  Book,
  BookNote,
  BookReview,
  BrowsePage,
  Library,
  NotebookEntry,
  PagedModel,
  Shelf,
} from "../../src/types.js";

export function createBook(overrides: Partial<Book> = {}): Book {
  return {
    id: 1,
    libraryId: 1,
    libraryName: "Classics",
    primaryFile: {
      id: 11,
      bookId: 1,
      fileName: "Pride and Prejudice - Jane Austen.epub",
      fileSubPath: "Jane Austen",
      book: true,
      folderBased: false,
      bookType: "EPUB",
      fileSizeKb: 512,
      extension: "epub",
      addedOn: "2026-01-01T10:00:00Z",
    },
    addedOn: "2026-01-01T10:00:00Z",
    metadata: {
      bookId: 1,
      title: "Pride and Prejudice",
      publisher: "T. Egerton",
      publishedDate: "1813-01-28",
      description: "<p>A novel of manners.</p>",
      language: "en",
      pageCount: 432,
      authors: ["Jane Austen"],
      categories: ["Fiction", "Romance"],
      tags: [],
      titleLocked: false,
    },
    readStatus: "UNREAD",
    shelves: [],
    alternativeFormats: [],
    supplementaryFiles: [],
    ...overrides,
  };
}

/** A book as list endpoints return it: no description, fewer fields. */
export function createListBook(overrides: Partial<Book> = {}): Book {
  const book = createBook(overrides);
  const { description: _description, titleLocked: _titleLocked, ...metadata } = book.metadata ?? {};
  return { ...book, metadata: { ...metadata, allMetadataLocked: false } };
}

export function createBrowsePage<T>(content: T[], page: Partial<BrowsePage<T>["page"]> = {}): BrowsePage<T> {
  const size = page.size ?? 20;
  const totalElements = page.totalElements ?? content.length;
  return {
    content,
    page: {
      number: page.number ?? 0,
      size,
      totalElements,
      totalPages: page.totalPages ?? Math.ceil(totalElements / size),
      cursor: "opaque-cursor",
    },
    links: [{ rel: "self", href: "/api/v1/books/page?cursor=opaque-cursor", type: "application/json" }],
  };
}

export function createPagedModel<T>(content: T[], page: Partial<PagedModel<T>["page"]> = {}): PagedModel<T> {
  const size = page.size ?? 20;
  const totalElements = page.totalElements ?? content.length;
  return {
    content,
    page: {
      number: page.number ?? 0,
      size,
      totalElements,
      totalPages: page.totalPages ?? Math.ceil(totalElements / size),
    },
  };
}

export function createLibrary(overrides: Partial<Library> = {}): Library {
  return {
    id: 1,
    name: "Classics",
    watch: false,
    paths: [{ id: 1, path: "/books/classics" }],
    formatPriority: [],
    allowedFormats: [],
    organizationMode: "BOOK_PER_FILE",
    metadataSource: "EMBEDDED",
    ...overrides,
  };
}

export function createShelf(overrides: Partial<Shelf> = {}): Shelf {
  return { id: 3, name: "To read", icon: "bookmark", iconType: "LUCIDE", userId: 1, publicShelf: false, bookCount: 2, ...overrides };
}

export function createAuthorDetails(overrides: Partial<AuthorDetails> = {}): AuthorDetails {
  return {
    id: 7,
    name: "Jane Austen",
    description: "English novelist.",
    nameLocked: false,
    descriptionLocked: false,
    asinLocked: false,
    photoLocked: false,
    ...overrides,
  };
}

export function createAuthorSummary(overrides: Partial<AuthorSummary> = {}): AuthorSummary {
  return { id: 7, name: "Jane Austen", bookCount: 6, hasPhoto: false, ...overrides };
}

export function createNote(overrides: Partial<BookNote> = {}): BookNote {
  return {
    id: 5,
    userId: 1,
    bookId: 1,
    title: "Opening line",
    content: "A truth universally acknowledged.",
    createdAt: "2026-01-02T09:00:00",
    updatedAt: "2026-01-02T09:00:00",
    ...overrides,
  };
}

export function createReview(overrides: Partial<BookReview> = {}): BookReview {
  return {
    id: 9,
    metadataProvider: "GoodReads",
    reviewerName: "A reader",
    title: "Timeless",
    rating: 5,
    date: "2025-05-01T00:00:00Z",
    body: "Still sharp.",
    spoiler: false,
    ...overrides,
  };
}

export function createNotebookEntry(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
  return {
    id: 21,
    type: "HIGHLIGHT",
    bookId: 1,
    bookTitle: "Pride and Prejudice",
    text: "It is a truth universally acknowledged",
    note: null,
    color: "#ffff00",
    style: "highlight",
    chapterTitle: "Chapter 1",
    primaryBookType: "EPUB",
    createdAt: "2026-01-03T08:00:00",
    updatedAt: "2026-01-03T08:00:00",
    ...overrides,
  };
}
