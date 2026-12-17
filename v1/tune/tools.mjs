// The tool definitions the spike measures: what the engines are shown today (descriptions lightly trimmed, backticks
// removed). One entry per tool key. `name` is the prefixed name an engine shows the model (server_tool).

const QUERY_DESCRIPTION = `Search the knowledge base using a query document — one or more typed sub-queries combined for best recall.

Each result includes a line field with the absolute 1-indexed line of the best match in the source markdown. To read more context around a hit, call get(file, fromLine = max(1, line - 20), maxLines = 80, lineNumbers = true).

## Query Types

lex — BM25 keyword search. Fast, exact, no LLM needed.
Full lex syntax:
- term — prefix match ("perf" matches "performance")
- "exact phrase" — phrase must appear verbatim
- -term or -"phrase" — exclude documents containing this

Good lex examples:
- "connection pool" timeout -redis
- "machine learning" -sports -athlete
- handleError async typescript

vec — Semantic vector search. Write a natural language question. Finds documents by meaning, not exact words.
- how does the rate limiter handle burst traffic?
- what is the tradeoff between consistency and availability?

hyde — Hypothetical document. Write 50-100 words that look like the answer. Often the most powerful for nuanced topics.
- The rate limiter uses a token bucket algorithm. When a client exceeds 100 req/min, subsequent requests return 429 until the window resets.

## Strategy

Combine types for best results. First sub-query gets 2x weight — put your strongest signal first.

| Goal | Approach |
|------|----------|
| General search (recommended) | Pass query — auto-expanded into typed variants, fused, reranked |
| Know exact term/name | lex only |
| Concept search | vec only |
| Best recall | lex + vec |
| Complex/nuanced | lex + vec + hyde |
| Unknown vocabulary | Pass query with natural language so the server auto-expands it |`;

const DOCS_DESCRIPTION = 'Structure and text of a .docx as 0-based blocks (paragraphs, headings, tables, images, charts) with a 200-character preview each; the block indexes are what docs_apply ops target. Flags add comments, tracked changes, styles, sections, fields, notes or header/footer text. Use full for whole block text, range to narrow.';

export const TOOLS = {
  query: {
    key: 'query',
    name: 'memory_read_query',
    description: QUERY_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: "Plain-text query, auto-expanded by the SDK into lex/vec/hyde variants, fused via RRF and reranked. Recommended default for most searches. Mutually exclusive with 'searches'." },
        searches: {
          type: 'array',
          maxItems: 10,
          description: "Typed sub-queries to execute (lex/vec/hyde). First gets 2x weight. Use for precise control over retrieval strategy. Mutually exclusive with 'query'.",
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['lex', 'vec', 'hyde'], description: 'lex = BM25 keywords (supports "phrase" and -negation); vec = semantic question; hyde = hypothetical answer passage' },
              query: { type: 'string', description: 'The query text. For lex: use keywords, "quoted phrases", and -negation. For vec: natural language question. For hyde: 50-100 word answer passage.' },
            },
            required: ['type', 'query'],
          },
        },
        limit: { type: 'number', description: 'Max results (default: 10)' },
        minScore: { type: 'number', description: 'Min relevance 0-1 (default: 0)' },
        candidateLimit: { type: 'number', description: 'Maximum candidates to rerank (default: 40, lower = faster but may miss results)' },
        intent: { type: 'string', description: "Background context to disambiguate the query. Example: query='performance', intent='web page load times and Core Web Vitals'. Does not search on its own." },
        collections: { type: 'array', items: { type: 'string' }, description: 'Filter to collections (OR match)' },
        rerank: { type: 'boolean', description: 'Rerank results using LLM (default: true). Set to false for faster results on CPU-only machines.' },
      },
    },
  },
  docs_read: {
    key: 'docs_read',
    name: 'genoffice_docs_read',
    description: DOCS_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'path of the .docx' },
        comments: { type: 'boolean', description: 'list every comment (id, author, date, parent id, anchored block and text, resolved state) for reply_comment / resolve_comment / delete_comment' },
        fields: { type: 'boolean', description: 'list every field (SEQ, REF, DATE, PAGE, TOC ...) with its block index, instruction, cached result and whether Word recomputes it on open' },
        full: { type: 'boolean', description: 'whole block text instead of a 200-character preview' },
        header_footer: { type: 'boolean', description: 'the header and footer text per variant ({PAGE} / {NUMPAGES} tokens)' },
        html: { type: 'boolean', description: 'also return the range as restricted HTML' },
        max_chars: { type: 'integer', minimum: 0, description: 'preview length per block (default 200); clipped text ends in ...(+n chars)' },
        notes: { type: 'boolean', description: 'list footnotes and endnotes (ids for delete_note, anchored block index)' },
        properties: { type: 'boolean', description: 'the document properties of the file (core, app, custom and customTypes — the vt type each custom value is stored as)' },
        range: { type: 'string', description: 'block index range (default: all)' },
        revisions: { type: 'boolean', description: 'list pending tracked changes (ids for accept_changes / reject_changes, type, author, block index, text)' },
        sections: { type: 'boolean', description: 'page setup per section (paper, orientation, margins, columns, block range) for set_page_setup' },
        styles: { type: 'boolean', description: 'list the styles defined in the document (ids for applyStyle / define_style, type, parent, usage count)' },
      },
      required: ['file'],
    },
  },
  control: {
    key: 'control',
    name: 'phone_phone_battery',
    description: 'Get the current battery level and charging status. Tier: auto.',
    parameters: {
      type: 'object',
      properties: {
        device: { type: 'string', description: 'Device name; optional when one phone is connected' },
      },
      additionalProperties: false,
    },
  },
};
