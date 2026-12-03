// CaseLink limits (P-139). Application limits, not browser limits: conservative engineering
// targets, adjustable here only. Every decode checks them before allocating the next part.

export const CASE_LIMITS = {
  /** Link length (whole URL) that most chat and mail tools carry intact. */
  compactLinkChars: 2_000,
  /** Above this, links are shown with a prominent compatibility warning. */
  warnLinkChars: 8_000,
  /** Longest link the app generates; larger cases are shared as a .qvcase file. */
  maxLinkChars: 32_000,
  /** Largest .qvcase file accepted (compressed bytes). */
  maxFileBytes: 25 * 1024 * 1024,
  /** Largest expanded container accepted (stops decompression bombs early). */
  maxExpandedBytes: 64 * 1024 * 1024,
  /** Largest JSON header (bytes). */
  maxHeaderBytes: 2 * 1024 * 1024,
  maxDatasets: 20,
  maxColumns: 500,
  maxQueries: 50,
  maxSqlChars: 200_000,
  maxTextChars: 4_000,
  maxNameChars: 128,
  maxResultRows: 1_000,
  maxResultCells: 200_000,
  maxCellChars: 2_000,
  maxCriteria: 64,
  maxFindings: 64,
  maxRules: 200,
  maxExpectations: 50,
  /** Deepest JSON nesting accepted in the header. */
  maxDepth: 24,
} as const;
