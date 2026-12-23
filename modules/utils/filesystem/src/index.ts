/** Technology-independent filesystem observations. No selection policy. */
export type EntryKind = 'file' | 'directory' | 'symlink' | 'other';
export interface DirectoryEntry { readonly name: string; readonly kind: EntryKind }
export type ReadDirectoryEntries = (directory: string) => Promise<readonly DirectoryEntry[]>;
export type ReadTextFile = (file: string) => Promise<string>;
export type ReadBinaryFile = (file: string) => Promise<Uint8Array>;
export type InspectPath = (path: string) => Promise<EntryKind | undefined>;

export type CanonicalPath = (path: string) => Promise<string>;
