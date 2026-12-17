const fs = require('fs');
const path = require('path');

/**
 * Knowledge Base Service
 *
 * Loads the curated platform documentation (markdown files) and provides
 * keyword-based retrieval so the AI assistant can answer questions about how
 * the Itiyum platform works. The docs contain NO personal data, client info,
 * business financials or other sensitive information - they describe the
 * platform's features, roles and workflows only.
 */
class KnowledgeService {
  constructor() {
    this.KNOWLEDGE_DIR = path.join(__dirname, '..', 'knowledge-base');
    this.docsCache = null;
    this.loadedAt = 0;
    this.TTL = 15 * 60 * 1000; // 15 minutes
  }

  /**
   * Read all markdown documents from the knowledge base directory.
   * File names (without extension) become the document id/title.
   */
  loadDocs() {
    let files = [];
    try {
      files = fs.readdirSync(this.KNOWLEDGE_DIR)
        .filter(f => f.endsWith('.md'))
        .sort();
    } catch (err) {
      console.error('⚠️  Could not read knowledge base directory:', err.message);
      return [];
    }

    return files.map(file => {
      const id = path.basename(file, '.md');
      try {
        const content = fs.readFileSync(path.join(this.KNOWLEDGE_DIR, file), 'utf8');
        return { id, title: this.titleFromId(id), content: content.trim() };
      } catch (err) {
        console.error(`⚠️  Could not read knowledge doc ${file}:`, err.message);
        return null;
      }
    }).filter(Boolean);
  }

  /**
   * Convert a file id like "03-restaurant-discovery" into a readable title.
   */
  titleFromId(id) {
    return id
      .replace(/^\d+-/, '')
      .replace(/-/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase());
  }

  /**
   * Get (and cache) all documents.
   */
  getDocs() {
    if (!this.docsCache || Date.now() - this.loadedAt > this.TTL) {
      this.docsCache = this.loadDocs();
      this.loadedAt = Date.now();
    }
    return this.docsCache;
  }

  /**
   * Tokenize text into lowercase alphanumeric words, dropping common
   * stopwords so relevance scoring focuses on meaningful terms.
   */
  tokenize(text) {
    const STOPWORDS = new Set([
      'the','a','an','and','or','of','to','for','on','in','at','with','is','are',
      'was','were','be','been','being','do','does','did','can','could','will','would',
      'should','have','has','had','i','you','we','they','them','it','this','that',
      'these','those','there','their','your','my','our','me','my','how','what','when',
      'where','which','who','why','from','by','as','if','then','so','not','no','yes',
      'please','tell','about','just','really','only','more','most','some','any','all',
      'very','much','many','okay','know','mean','like','get','make','use','using'
    ]);
    return (String(text).toLowerCase().match(/[a-z0-9]+/g) || [])
      .filter(word => !STOPWORDS.has(word));
  }

  /**
   * Score a document against query tokens. Titles weigh more than body.
   */
  scoreDoc(doc, queryTokens) {
    const titleTokens = new Set(this.tokenize(doc.title));
    const body = doc.content.toLowerCase();
    let score = 0;
    for (const token of queryTokens) {
      if (titleTokens.has(token)) score += 5;
      else if (body.includes(token)) score += 1;
    }
    return score;
  }

  /**
   * Retrieve the most relevant documents for a query (top N by score).
   */
  getRelevantDocs(query, limit = 4) {
    const docs = this.getDocs();
    const queryTokens = this.tokenize(query);

    if (queryTokens.length === 0) {
      return docs.slice(0, Math.min(2, docs.length));
    }

    const scored = docs
      .map(doc => ({ doc, score: this.scoreDoc(doc, queryTokens) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(x => x.doc);

    return scored.length > 0 ? scored : docs.slice(0, Math.min(2, docs.length));
  }

  /**
   * Get the overview document (always relevant as a high-level reference).
   */
  getOverviewDoc() {
    const docs = this.getDocs();
    return docs.find(d => d.id === '00-overview' || d.id.includes('overview'))
      || docs[0]
      || null;
  }

  /**
   * Build a context string from the overview plus the most relevant docs,
   * formatted as clearly delimited sections the AI can quote.
   */
  buildContext(query) {
    const docs = this.getDocs();
    if (docs.length === 0) {
      return '';
    }

    const selected = [];
    const overview = this.getOverviewDoc();
    if (overview) selected.push(overview);

    this.getRelevantDocs(query).forEach(doc => {
      if (!selected.find(s => s.id === doc.id)) {
        selected.push(doc);
      }
    });

    // Cap total sections so the prompt stays within a reasonable size.
    const capped = selected.slice(0, Math.min(5, selected.length));

    let context = '\n\n=== ITIYUM PLATFORM KNOWLEDGE BASE ===';
    context += '\nUse the documentation below to answer questions about how the Itiyum platform works.';
    context += '\nThis documentation describes platform features and workflows. It does NOT contain any user, client, customer, business financial or other private data.';
    context += '\nIf the answer is not in this documentation OR in the data sections provided above, say you are not certain and suggest the user check the relevant page on Itiyum.';

    for (const doc of capped) {
      context += `\n\n--- SOURCE: ${doc.title} ---\n${doc.content}`;
    }
    context += '\n\n=== END OF PLATFORM KNOWLEDGE BASE ===\n';

    return context;
  }
}

module.exports = new KnowledgeService();
