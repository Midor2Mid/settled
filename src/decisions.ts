import type { Session, Turn } from "./reader.js";

/**
 * Finds decision-shaped moments in a transcript.
 *
 * Deliberately **deterministic**. An LLM extractor would carry the exact failure
 * that constraint #1 exists to prevent: it invents a decision, the reader cannot
 * tell, and there is no ground truth to check it against. Every candidate here is
 * literal text lifted from the transcript with a citation, so it can be wrong but
 * never fabricated — and a false positive costs one skimmed line.
 *
 * This is a candidate finder, not an oracle. The human judges.
 *
 * The load-bearing insight is structural rather than lexical: **the real decision
 * points are short human replies landing on a long preceding proposal.** "use
 * TypeScript", "commit it", "set it up". The decision itself is barely any words;
 * what was decided lives in the assistant turn immediately before it. Keyword
 * matching alone finds discussion of decisions; the pairing finds the decisions.
 */

export type DecisionKind = "directive" | "constraint" | "approval" | "preference" | "recorded" | "rejection" | "defect";

export interface DecisionCandidate {
    /**
     * Where this came from. Citations differ per source, so readers must know.
     *
     * `jira` and `chat` are both declared before their readers exist, so the
     * publication deny in export.ts can be written and tested first. Jira
     * unblocked 2026-08-25: local ingestion was never the risk, publication is —
     * and Jira content is already in the archive incidentally, via MCP tool
     * results in 329 transcripts. `chat` stays denied; see export.ts.
     */
    readonly source: "transcript" | "git" | "jira" | "docs" | "chat";
    readonly kind: DecisionKind;
    /** The literal text that constitutes the decision. Never paraphrased. */
    readonly text: string;
    /**
     * The text ranking searches. Never displayed.
     *
     * These were one field until 2026-09-07, and separating them is what made the
     * truncation fix safe. Citing the operative sentence instead of the turn's
     * opening is strictly better for a reader - but `text` was also the scoring
     * surface, so shortening it concentrated query terms and reshuffled the
     * ranking. Measured: the natural-phrasing eval fell 8/8 -> 7/8, and the query
     * "should we build the archiver first" was answered by two copies of a code
     * fragment reading "Run `npm run build` first." - a 26-character citation
     * whose term density beat the real answer, which was still present, correctly
     * cited as "build the archive job", at a higher raw score.
     *
     * So a citation may narrow; the haystack may not. This holds whatever the
     * display becomes, and it is why `text` can be trusted as evidence without
     * that trust costing recall.
     */
    readonly searchText: string;
    /** What it was a decision *about* — the preceding assistant turn, if any. */
    readonly context: string | null;
    readonly score: number;
    readonly timestamp: string | null;
    readonly sessionId: string | null;
    readonly sessionTitle: string | null;
    readonly projectSlug: string;
    /** Index into session.turns, so a caller can widen the citation. */
    readonly turnIndex: number;
}

interface Rule {
    readonly kind: DecisionKind;
    readonly pattern: RegExp;
    readonly weight: number;
    /** Which role this rule applies to. */
    readonly role: "human" | "assistant";
    /**
     * Only apply to turns no longer than this. Some phrasings are decisive only
     * when brief: "more ideas" is a rejection, whereas "another idea like X" in a
     * 340-character message is additive. Length is the discriminator the data
     * supports.
     */
    readonly maxChars?: number;
    /**
     * The pattern only means anything at the START of a turn.
     *
     * Declared rather than inferred from `pattern.source`, because inference is
     * wrong here: the rejection rule is built with `new RegExp` from nine joined
     * alternatives, the first of which begins `^\s*(no|nope|nah)`, so its source
     * starts with "^" while the rule as a whole is unanchored.
     *
     * `citedSegment` needs this. An anchored rule fires on the turn's opening, so
     * the sentence it justifies is the FIRST one - re-testing the same pattern
     * against every sentence re-anchors it, and any later sentence that happens
     * to start with the keyword steals the citation. Observed before this flag
     * existed: a turn opening "Yes, ship the caching change as proposed." was
     * cited as `approval | Right now the tests are red on main, so hold the
     * merge` - the citation contradicted the decision AND the kind beside it.
     */
    readonly anchored?: boolean;
}

/**
 * Patterns are anchored where the grammar allows it. An unanchored "use" matches
 * every sentence containing the word; "^use" matches an instruction.
 */
const RULES: readonly Rule[] = [
    // Human instructions — the strongest signal, because they are what actually happened.
    {
        kind: "directive",
        role: "human",
        weight: 5,
        anchored: true,
        // Verb list widened after evaluation: "check the transcript formats" was
        // a real instruction that went undetected purely because `check` was
        // absent. Recall here is cheap — a false positive costs one skimmed line —
        // so the list errs wide.
        pattern:
            /^\s*(use|switch to|go with|let'?s (use|go|do)|make it|do it|build|set (it )?up|commit|register|install|run|add|remove|drop|delete|rename|keep|revert|rollback|continue with|start with|pick|check|verify|test|measure|fix|update|write|create|show|list|review|look at|try|replace|move|split|merge|refactor|document|explain|generate|extract|publish|deploy|enable|disable|skip|ignore|push|confirm|merge|release|ship|land|backport|wire|tag|bump|sync|port|clean up|open)\b/i,
    },
    {
        kind: "approval",
        role: "human",
        weight: 4,
        anchored: true,
        // `fine` and `fair enough` added 2026-09-08, from a gap `chat.probe.test.ts`
        // found by scoring a thread written before the extractor was pointed at it:
        // "fine, exponential from 5s" is a plain approval in workplace English and
        // matched nothing. The anchor is what makes widening safe - only a LEADING
        // "fine" counts, so "works fine" and "that runs fine" are untouched. A
        // caveated "fine, but ..." is claimed by the soft-rejection rule below at
        // weight 6, because the caveat is the decision, not the concession.
        pattern:
            // `fine(?!-)` rather than `fine`: \b sits happily before a hyphen, so
            // the bare form matched "fine-grained locking is the way" - a
            // technical opinion filed as an approval of whatever came before it.
            // Same for fine-tune and fine-tuning, which a dev types often.
            /^\s*(yes|yep|yeah|ok(ay)?|sure|fine(?!-)|fair enough|approved?|agreed?|go ahead|proceed|ship it|lgtm|correct|right|exactly|do that|that one)\b/i,
    },
    // Constraints are the most valuable kind to preserve — they explain why an
    // obvious-looking option was not taken, which is the thing nobody records.
    {
        kind: "constraint",
        role: "human",
        weight: 5,
        pattern: /\b(don'?t|do not|never|no longer|stop|avoid|instead of|rather than|not the|without)\b/i,
    },
    // Rejections are the highest-value record and the least likely to be written
    // down anywhere: they are the only trace of why an obvious-looking option was
    // not taken. Without them a decision log reads as if nothing was ever
    // considered and discarded.
    {
        kind: "rejection",
        role: "human",
        // Weight 6, above the generic-negation constraint rule at 5. Both match
        // "don't", and ties are won by whichever rule is listed first — which
        // silently filed "I don't like this idea, more ideas?" as a constraint,
        // losing the clearest rejection in the corpus. A specific match must beat
        // a generic one, and rejections are the highest-value kind.
        weight: 6,
        // Rebuilt from data, not intuition. An audit of 269 undetected short human
        // turns across 314 sessions found that explicit rejection ("I don't like
        // this") is rare. The real shapes are:
        //   soft   — "seems OK, but can add more styles?"
        //   redo   — "more ideas", "give me better ideas", "other versions"
        //   too-X  — "just wall of text is too boring"
        // A redo request IS a rejection: asking for more means what was given
        // failed. That reading is what took detected rejections from 3 to a real
        // number, and it is the category CONSTRAINTS.md calls most valuable.
        pattern: new RegExp(
            [
                // "No need", "no problem" and friends open with "no" but decide
                // nothing against the proposal, so they are excluded explicitly.
                /^\s*(no|nope|nah)\b(?!\s+(need|problem|worries|worry|rush|thanks))/,
                /\b(don'?t|didn'?t|do not) (like|want)\b/,
                /\bnot (good|useful|right|enough|worth|interesting|easy|smooth|clear)\b/,
                /\bnothing here\b/,
                /\bisn'?t (right|enough|useful|good)\b/,
                /\btoo (generic|small|big|slow|complex|abstract|obvious|vague|niche|boring|much|long|over|simple)\b/,
                /\bthink again\b/,
                // soft rejection: concedes, then asks for change
                /\b(seems?|looks?|feels?|sounds?) (ok|okay|fine|good|better|nice)\b.{0,40}\b(but|however|though)\b/,
                // The same shape without a "seems"/"looks" in front of it. Needed
                // once `fine` became an approval word: "fine, but can we do X
                // instead" would otherwise be filed as approval of the very thing
                // it qualifies. Anchored, so only a leading concession counts - a
                // "but" deep in a long turn is ordinary prose, not a rejection.
                // `fine(?!-)` for the same reason the approval rule carries it:
                // \b sits happily before a hyphen, so the bare word matched
                // "Fine-grained locking is fast, but it is a lot of code" and
                // filed a technical opinion as a rejection at weight 6 - undoing
                // the guard the approval rule was given one commit earlier.
                /^\s*(ok(ay)?|fine(?!-)|sure|right|yes)\b.{0,40}\b(but|however|though)\b/,
                /\b(instead of|rather than) (this|that|it)\b/,
            ]
                .map((r) => r.source)
                .join("|"),
            "i",
        ),
    },
    // Redo requests — a rejection by implication, since asking for more means
    // what was given failed. Length-gated: brief phrasing is what makes these
    // decisive. "more ideas" rejects; "another idea like X" inside a long
    // message is additive, and gating on length separates them without needing
    // sentiment analysis.
    {
        kind: "rejection",
        role: "human",
        weight: 5,
        maxChars: 140,
        pattern: new RegExp(
            [
                /\b(more|better|other|another|new|different) (ideas?|versions?|options?|examples?|styles?|choices?|alternatives?)\b/,
                /\b(give me|need|want|show me) (something |some )?(more|better|other|new|different)\b/,
                /^\s*(more|again|redo|retry|try again)\b/,
                /\bmore creativity\b/,
                /\bcloser to (me|myself)\b/,
            ]
                .map((r) => r.source)
                .join("|"),
            "i",
        ),
    },
    // Problem reports. Distinct from rejection: "I don't want this" and "this is
    // broken" lead to different follow-up work, and in a decision log a defect is
    // usually the *reason* something later changed.
    {
        kind: "defect",
        role: "human",
        weight: 5,
        pattern: new RegExp(
            [
                /\b(does ?n'?t|do ?n'?t|did ?n'?t|not) (work|working|look|seem|display|load|render|show|open|run)\b/,
                /\bseems? not\b/,
                /\b(can you|please|possible to|could you) fix\b/,
                /\b(is|are|was|were) (broken|wrong|missing|failing|covered|blank|empty)\b/,
                /^\s*why (no|not|is|does|isn'?t|does ?n'?t|are)\b/,
                /\bno (board|output|result|response|data|content)\b/,
                /\b(lagging|laggy|not smooth|freezes?|crashes?|hangs?)\b/,
                /\bstill (not|does ?n'?t|broken|failing|wrong)\b/,
            ]
                .map((r) => r.source)
                .join("|"),
            "i",
        ),
    },
    {
        kind: "preference",
        role: "human",
        weight: 3,
        // The bare forms matter: "want bigger scale" was missed by requiring a
        // literal "I want". People drop the pronoun when giving direction.
        pattern: /(\bi (want|prefer|like|need|think|feel)\b|^\s*(want|prefer|need)\b|\bwe should\b|\bbetter to\b|\bi'?d rather\b|\bfeels? (like|too)\b)/i,
    },
    // The assistant recording a choice. Weaker: it is often proposal rather than
    // conclusion, which is exactly why the human pairing above matters more.
    {
        kind: "recorded",
        role: "assistant",
        weight: 3,
        pattern: /\b(my call|my recommendation|decided|decision:|going with|i'?ll use|we'?ll use|chose|chosen|the answer is|verdict)\b/i,
    },
];

/**
 * Conclusions as a PERSON writes them, for sources whose turns are speech.
 *
 * `CONCLUSION_PATTERNS` below is not general-purpose, and the probe named why:
 * it recognises decisions that announce themselves - "my call:", "verdict:",
 * "decided:", "I'd go with" - which is the register of the only author it has
 * ever read. On this corpus the assistant is Claude. "We should use exponential
 * backoff starting at 5 seconds instead of a flat 30." is how a colleague writes
 * and matches none of it.
 *
 * These patterns are deliberately NOT added there, and the measurement is the
 * reason. Two candidate fixes were tested against the real archive and both are
 * worse than the gap:
 *
 * - Widening `CONCLUSION_PATTERNS` reopens the bug the 2026-08-24 decision
 *   closed: the assistant path runs on 1,460 long turns per 400 transcripts, and
 *   plain modal phrasing is ordinary Claude prose. That decision capped
 *   conclusions at two per turn precisely so one essay could not flood the log.
 * - Letting human turns match past the opening 600 characters floods worse. In
 *   400 transcripts, 515 of 1,018 human turns exceed 600 characters, and 312 of
 *   those carry plain-register phrasing only past that mark - but sampling twelve
 *   of them found twelve **pasted code diffs**, matching inside code comments
 *   ("rather than blocking the save", "rather than the first value seen"), on
 *   turns up to 120,283 characters. The head gate is not a bug; it is what keeps
 *   pasted files out, and a long human turn here is a paste, not speech.
 *
 *   How to re-derive that, because an audit on 2026-09-11 could not: take the
 *   400 most recent `*.jsonl` under the archive's `projects/` by sorted path,
 *   read each with `readSession`, and count human turns over 600 characters
 *   whose first 600 characters do NOT match
 *   `/\b(we should|let'?s|i'?d rather|i think we|i want|better to|instead of|rather than)\b/i`
 *   while the remainder does. The numbers drift with the corpus; the ratio and
 *   the twelve-of-twelve sample are what the argument rests on.
 *
 * So the register gap is real, and real only where a long turn is genuinely
 * someone talking - which is `chat`, and the extractor now derives that from
 * `source` rather than trusting a caller to pass a matching flag.
 *
 * Weights sit below the self-announcing forms on purpose: an explicit "my call:"
 * should still outrank an inferred "we should".
 */
const PLAIN_CONCLUSION_PATTERNS: readonly { readonly re: RegExp; readonly weight: number }[] = [
    { re: /\b(we|i) (decided|agreed|settled on)\b/i, weight: 5 },
    { re: /\bthe plan is\b|\bplan is to\b/i, weight: 4 },
    { re: /\bwe (should|ought to|will|need to)\b/i, weight: 4 },
    { re: /\bi'?d (rather|prefer|suggest|say)\b/i, weight: 4 },
    { re: /\b(go|going|stick|sticking) with\b/i, weight: 4 },
    // `let's` or `let us`, never the verb "lets". The apostrophe-optional form
    // matched "This lets the cache expire on its own", turning every "X lets us
    // Y" sentence in a long chat message into a recorded decision.
    { re: /\b(let's|let us)\b/i, weight: 3 },
    { re: /\bno need to\b|\bnot worth\b/i, weight: 3 },
];

/**
 * Conclusions stated inside assistant prose.
 *
 * The recall hole this closes: excluding long assistant turns fixed a noise
 * problem but threw out the conclusions along with the prose — "never Teams",
 * one of the most consequential decisions in the project, was invisible. The
 * error was using the *whole turn* as the candidate. A 4,000-word turn can
 * contain one sentence that is a decision, so the unit of extraction for
 * assistant text is the **sentence**, not the turn.
 *
 * Patterns are stricter than the human ones on purpose. A human's instruction is
 * a decision by virtue of having been given; an assistant's sentence is only a
 * decision when it explicitly concludes. Anything softer is proposal or analysis.
 */
const CONCLUSION_PATTERNS: readonly { readonly re: RegExp; readonly weight: number }[] = [
    { re: /\bmy call\b\s*[:—–-]/i, weight: 6 },
    { re: /\bmy (recommendation|pick|vote|answer)\b\s*[:—–-]/i, weight: 6 },
    { re: /^\s*(decided|decision)\b\s*[:—–-]/i, weight: 6 },
    { re: /^never\s+\S/i, weight: 6 }, // "Never Teams", "Never inject into a model's context"
    { re: /\b(kill criterion|non-negotiable|hard limit)\b/i, weight: 5 },
    { re: /\bverdict\b\s*[:—–-]/i, weight: 5 },
    { re: /\bi'?d (take|go with|pick|back|recommend|choose)\b/i, weight: 5 },
    { re: /\b(we|i) (are|am)? ?(going with|not doing|will use|won'?t)\b/i, weight: 4 },
    { re: /\bthe (answer|choice) is\b/i, weight: 4 },
    { re: /\bruled out\b|\bdiscarded\b|\bcut from\b/i, weight: 4 },
];

/** At most this many conclusions per assistant turn, so one essay cannot flood the log. */
const MAX_CONCLUSIONS_PER_TURN = 2;

/**
 * Splits prose into candidate sentences. Markdown line structure is meaningful —
 * a bolded lead-in or a list item is usually the claim — so lines are split
 * before sentences.
 */
export function proseSegments(text: string): string[] {
    const out: string[] = [];
    for (const line of text.split("\n")) {
        // Strip markdown scaffolding *including list numbering*. Missing the
        // numbering is what hid "4. **Never Teams.**": the sentence no longer
        // began with the word the pattern anchored on.
        const stripped = line
            .replace(/^[\s>*\-–—#]+/, "")
            .replace(/^\d+[.)]\s+/, "")
            .replace(/^\*\*/, "")
            .trim();
        if (!stripped) continue;
        for (const sentence of stripped.split(/(?<=[.!?])\s+(?=[A-Z"'`*])/)) {
            const s = sentence.trim();
            if (s.length >= 12 && s.length <= 400) out.push(s);
        }
    }
    return out;
}

/**
 * Decision-bearing sentences inside a block of prose, strongest first.
 *
 * Used for long assistant turns and for git commit bodies, which are the same
 * shape: mostly narrative, occasionally one sentence that decides something.
 */
export function proseConclusions(
    text: string,
    patterns: readonly { readonly re: RegExp; readonly weight: number }[] = CONCLUSION_PATTERNS,
): { text: string; weight: number }[] {
    const found: { text: string; weight: number }[] = [];
    for (const segment of proseSegments(text)) {
        let best = 0;
        for (const { re, weight } of patterns) {
            if (re.test(segment) && weight > best) best = weight;
        }
        if (best > 0) found.push({ text: segment.replace(/\*\*/g, ""), weight: best });
    }
    found.sort((a, b) => b.weight - a.weight);
    return found.slice(0, MAX_CONCLUSIONS_PER_TURN);
}

/** Harness noise that survives the `meta` filter but is not a human decision. */
const NOISE = /^\s*(continue|next|go on|more|thanks?|thank you|nice|cool|great|hmm+|\.|\?|!)\s*$/i;

/** Short replies are decisions; long ones are discussion. */
const SHORT_TURN_CHARS = 220;

function collapse(text: string, max: number): string {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** How much of a turn a citation may carry. */
const CITATION_CHARS = 400;

/**
 * The sentence to cite for a turn too long to quote whole.
 *
 * `collapse(text, 400)` on its own cites the OPENING 400 characters, which is
 * right only when the decision is stated up front. When it is not, the result is
 * worse than a miss: a confident, well-formed citation of a real turn that stops
 * before the thing it was cited for, and nothing in the output says so.
 *
 * Measured by running both versions over one corpus, because the first attempt
 * compared runs three days apart and the archiver had grown the corpus in
 * between - the +266 candidates that looked like an effect of the fix were
 * entirely that growth. Controlled, on 4,180 candidates: **607 of 1,273
 * transcript citations (47.7%) were truncated, now 2 (0.2%)**. 605 citations
 * changed and every one got shorter; the candidate count is identical, because
 * this changes what a candidate quotes and never which candidates exist. Most
 * were directives, which genuinely do state themselves first - so that number is
 * exposure rather than breakage - but the failure was demonstrated on a real
 * shape by `chat.probe.test.ts`.
 *
 * So: segment the turn and quote the sentence that justifies the match. Later
 * matches win, because a conclusion tends to come last - the same reasoning the
 * assistant path already records ("a conclusion can sit thousands of characters
 * into a turn"). Only the rule that produced this candidate is considered, so the
 * citation can never disagree with the `kind` beside it; since kinds map
 * one-to-one onto rules today, that reduces to "the last matching sentence".
 *
 * Returns null when segmentation finds nothing to quote - a single sentence
 * longer than `proseSegments`' 400-character ceiling is the case that does this,
 * and the caller then falls back to the opening. That fallback is pinned by a
 * test rather than left as a surprise: it is the old behaviour, and the old
 * behaviour is the bug.
 */
function citedSegment(text: string, rule: Rule): string | null {
    const segments = proseSegments(text);
    const fits = (s: string): boolean => rule.maxChars === undefined || s.length <= rule.maxChars;

    // An anchored rule fired on the turn's opening, so the opening is the only
    // sentence it can honestly be said to justify. Taking the last match instead
    // re-anchors the pattern per sentence and lets a later sentence that merely
    // begins with the same word steal the citation - and the kind printed beside
    // it then describes a sentence that never matched at turn level.
    if (rule.anchored) {
        const first = segments[0];
        return first !== undefined && fits(first) && rule.pattern.test(first) ? first : null;
    }

    // Unanchored rules can fire anywhere, and a conclusion tends to come last -
    // the reasoning the assistant path already records.
    let winner: string | null = null;
    for (const segment of segments) {
        if (!fits(segment)) continue;
        if (!rule.pattern.test(segment)) continue;
        winner = segment;
    }
    return winner;
}

/**
 * The text ranking searches for a rule-matched turn: its opening, plus the cited
 * sentence when that sentence came from further in.
 *
 * Ranking read only the opening 400 characters until 2026-09-11, which kept it
 * bit-identical across the citation change but broke the invariant `searchText`
 * is named for. `text` may narrow; it may not fall OUTSIDE the haystack, or the
 * tool shows a decision and then reports it does not exist.
 *
 * Bounded on purpose. Appending one sentence is a fixed, small cost; searching
 * the whole turn would drag pasted diffs into the ranking surface, which is the
 * flood the 600-character head gate exists to prevent.
 */
function searchSurface(turn: string, citation: string): string {
    const head = collapse(turn, CITATION_CHARS);
    return head.includes(citation) ? head : `${head} ${citation}`;
}

/**
 * The assistant turn a human reply is responding to. Walks back past tool
 * traffic, which is the 94% of intervening turns that carry no proposal.
 */
function precedingProposal(turns: readonly Turn[], index: number): Turn | null {
    for (let i = index - 1; i >= 0 && i >= index - 12; i--) {
        const t = turns[i];
        if (t?.role === "assistant" && t.text.trim().length > 0) return t;
    }
    return null;
}

const STOPWORDS = new Set([
    "the","a","an","and","or","but","if","then","that","this","it","is","are","was","were","be","been",
    "to","of","in","on","for","with","as","at","by","from","up","out","so","do","does","did","not",
    "you","your","i","we","they","he","she","them","us","me","my","our","its","his","her",
    "can","will","would","should","could","have","has","had","just","now","one","also","about",
]);

function contentWords(text: string): Set<string> {
    const out = new Set<string>();
    for (const w of text.toLowerCase().split(/[^a-z0-9.+#-]+/)) {
        if (w.length > 2 && !STOPWORDS.has(w)) out.add(w);
    }
    return out;
}

/**
 * Is the preceding assistant turn plausibly what this reply is answering?
 *
 * The naive pairing — "take whatever the assistant said last" — is wrong
 * whenever the human changes the subject, and it fails loudly in practice: it
 * paired "use TypeScript" with a commit confirmation, because the proposal it
 * actually answered came several turns earlier. **Misleading context is worse
 * than no context**, so unless the reply shares real vocabulary with the
 * proposal, or is a bare approval (which by definition refers to whatever just
 * came), the context is dropped.
 */
function contextIsPlausible(decisionText: string, proposalText: string, kind: DecisionKind): boolean {
    // A bare "yes" / "commit it" can only refer to the immediately preceding turn.
    if (kind === "approval" && decisionText.length < 60) return true;

    const decisionWords = contentWords(decisionText);
    if (decisionWords.size === 0) return false;
    const proposalWords = contentWords(proposalText.slice(0, 1500));
    let shared = 0;
    for (const w of decisionWords) if (proposalWords.has(w)) shared++;
    // Half the decision's content words must appear in what it supposedly
    // answers, and at least two of them. A single coincidental word is how "use
    // TypeScript, record it in the decisions log" got paired with an unrelated
    // commit summary that happened to quote an old commit message.
    return shared >= 2 && shared / decisionWords.size >= 0.5;
}

export interface ExtractOptions {
    /**
     * What this session is. Stamped onto every candidate, and it decides
     * publication: `chat` is in `NEVER_PUBLISH_SOURCES`, so getting this wrong is
     * not cosmetic. It defaulted to "transcript" for every caller until
     * 2026-09-08, which meant pasted chat was labelled as a transcript and the
     * publication deny written for it could never fire.
     */
    readonly source?: DecisionCandidate["source"];
}

export function findDecisions(session: Session, options: ExtractOptions = {}): DecisionCandidate[] {
    const source = options.source ?? "transcript";
    // Derived, never passed. As two independent knobs both inconsistent states
    // were reachable: `{ source: "chat" }` silently lost plain-prose mining, and
    // `{ source: "transcript", minePlainProse: true }` re-opened the pasted-diff
    // flood that PLAIN_CONCLUSION_PATTERNS documents rejecting. The rule was
    // already written down as a caller obligation - "only for sources whose
    // turns are speech" - and an obligation a caller can forget is better
    // expressed as a derivation.
    const minePlainProse = source === "chat";
    const out: DecisionCandidate[] = [];
    const turns = session.turns;

    for (let i = 0; i < turns.length; i++) {
        const turn = turns[i]!;
        if (turn.role !== "human" && turn.role !== "assistant") continue;

        const text = turn.text.trim();
        if (!text || NOISE.test(text)) continue;

        const isShort = text.length <= SHORT_TURN_CHARS;

        // Assistant turns above the short threshold are handled FIRST and by
        // sentence, before any whole-turn rule runs. The threshold was twice this
        // until a test showed a 370-character turn containing "Never Teams" fell
        // into the short path, where the conclusion patterns do not apply — a
        // silent gap between the two mechanisms. Ordering matters: a conclusion can sit thousands
        // of characters into a turn, so gating on the opening 600 would drop it —
        // which is exactly how "never Teams" stayed invisible.
        if (turn.role === "assistant" && text.length > SHORT_TURN_CHARS) {
            for (const conclusion of proseConclusions(text)) {
                out.push({
                    source,
                    kind: "recorded",
                    text: collapse(conclusion.text, CITATION_CHARS),
                    // The sentence IS the candidate here, so there is no wider
                    // text to search - unchanged from before the split.
                    searchText: collapse(conclusion.text, CITATION_CHARS),
                    context: null, // the sentence IS the claim; surrounding prose would mislead
                    score: conclusion.weight,
                    timestamp: turn.timestamp,
                    sessionId: session.id,
                    sessionTitle: session.title ?? session.agentName,
                    projectSlug: session.projectSlug,
                    turnIndex: i,
                });
            }
            continue;
        }

        // Plain-register conclusions inside a long human turn, for sources whose
        // turns are speech. Computed BEFORE the rule gate below, because that gate
        // early-returns when nothing matches the opening 600 characters - which is
        // precisely the register case: a message that decides something in its
        // last sentence and says nothing rule-shaped before it.
        //
        // Additive rather than a replacement, and a test pins why: the probe's
        // long message is already found by the constraint rule, and its decision
        // sentence is line-wrapped such that "We should" lands in a fragment too
        // short to survive segmentation. Handing long human turns to prose mining
        // *instead* of the rules would lose it.
        const plain =
            minePlainProse && turn.role === "human" && text.length > SHORT_TURN_CHARS
                ? proseConclusions(text, PLAIN_CONCLUSION_PATTERNS)
                : [];

        /** Emit the plain conclusions, minus one the rule path has already cited. */
        const pushPlain = (alreadyCited: string | null): void => {
            for (const conclusion of plain) {
                const cited = collapse(conclusion.text, CITATION_CHARS);
                // Containment, not equality. For a turn between SHORT_TURN_CHARS
                // and the citation limit the rule path quotes the WHOLE turn, so
                // an equality check let the sentence inside it through as a
                // second candidate and the same decision was logged twice.
                if (alreadyCited !== null && alreadyCited.includes(cited)) continue;
                out.push({
                    source,
                    kind: "recorded",
                    text: cited,
                    searchText: cited,
                    context: null, // the sentence IS the claim
                    score: conclusion.weight,
                    timestamp: turn.timestamp,
                    sessionId: session.id,
                    sessionTitle: session.title ?? session.agentName,
                    projectSlug: session.projectSlug,
                    turnIndex: i,
                });
            }
        };

        // Short turns: match the opening, since a brief decision states itself up front.
        const head = text.slice(0, 600);

        // The winning rule is kept whole, not reduced to its kind and weight: the
        // citation below needs its pattern to find which sentence justified the match.
        let best: Rule | null = null;
        for (const rule of RULES) {
            if (rule.role !== turn.role) continue;
            if (rule.maxChars !== undefined && text.length > rule.maxChars) continue;
            if (!rule.pattern.test(head)) continue;
            if (!best || rule.weight > best.weight) best = rule;
        }
        if (!best) {
            pushPlain(null);
            continue;
        }

        let score = best.weight;

        // The structural signal: a short human turn following a proposal.
        const proposal = turn.role === "human" ? precedingProposal(turns, i) : null;
        if (turn.role === "human" && isShort) score += 3;
        if (turn.role === "human" && proposal) score += 2;
        // A long assistant turn matching a keyword is usually prose about
        // deciding rather than a decision.
        if (turn.role === "assistant" && !isShort) score -= 1;

        const keepContext = proposal !== null && contextIsPlausible(text, proposal.text, best.kind);

        // Whole turn when it fits; otherwise the sentence carrying the match,
        // falling back to the opening only when segmentation finds nothing.
        const citation =
            text.length <= CITATION_CHARS
                ? collapse(text, CITATION_CHARS)
                : collapse(citedSegment(text, best) ?? text, CITATION_CHARS);

        out.push({
            source,
            kind: best.kind,
            text: citation,
            // The head, plus the cited sentence when the citation came from
            // beyond it. Without that second half the invariant this field
            // documents is false: a citation could sit outside its own haystack,
            // and the tool displayed a decision it then denied existed - `won't
            // Never retry more than three times against the zebra endpoint`
            // followed by `Nothing in this thread decided "zebra endpoint"`,
            // which is the misleading silence this product exists to remove.
            searchText: searchSurface(text, citation),
            context: keepContext ? collapse(proposal!.text, 260) : null,
            score,
            timestamp: turn.timestamp,
            sessionId: session.id,
            sessionTitle: session.title ?? session.agentName,
            projectSlug: session.projectSlug,
            turnIndex: i,
        });

        // Any other decision in the same message. Skips the sentence just cited,
        // so a turn the rules already found does not appear twice.
        pushPlain(citation);
    }

    return out;
}

/**
 * Ranks candidates against a query. Every returned item still carries its
 * citation, so a bad match is auditable rather than merely wrong.
 */
/**
 * A match in the decision's own words outranks a match only in its surroundings.
 * Without this, asking about "typescript" ranked two commit confirmations above
 * the turn that literally said "use TypeScript" — the context happened to
 * mention the word, so peripheral hits beat the real answer.
 */
/**
 * Whether the term appears as a word rather than buried in a longer one. Rank 1
 * for "teams" was a commit whose only match was inside `teamsAppId`, above the
 * turn that said "Never Teams" — an identifier that contains the word is not the
 * decision that names it. A substring still counts, since plurals and inflections
 * are real matches; it just counts for less.
 */
function containsWord(haystack: string, term: string): boolean {
    // A replacer function, not a replacement string. The string form of this
    // escape is what broke it: `$&` in a replacement means "the matched text",
    // so the escape silently rewrote itself and `settled ask ".net"` died with
    // "Unterminated group". A function receives the character and returns it
    // escaped, with no token interpretation anywhere in the path.
    const escaped = term.replace(/[.*+?^${}()|[\]\\-]/g, (ch) => `\\${ch}`);
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`).test(haystack);
}

/**
 * Cadence vocabulary. A record of a scheduling decision never contains the word
 * "often" — it says "hourly", or names the schedule.
 */
const CADENCE: readonly string[] = [
    "hourly",
    "daily",
    "nightly",
    "weekly",
    "monthly",
    "every hour",
    "every day",
    "per run",
    "schedule",
    "cron",
];

/**
 * A question's vocabulary is not its answer's vocabulary.
 *
 * "How often does the archive run" scored the real answer — the commit
 * `register hourly scheduled task, hidden and battery-safe` — at **zero**, and
 * excluded it. Not a ranking failure: the question and the record share no word
 * at all, and no ordering reaches across that. Measured across the corpus, no
 * candidate contains both "archive" and an hour-word.
 *
 * So a small, deliberate mapping from interrogative to answer-shape, keyed on
 * the question's word rather than the answer's. It is deterministic, it is
 * listed here in full, and it stays narrow on purpose: a general synonym table
 * is how a keyword search becomes an unfalsifiable one. This entry exists
 * because a frequency question is the one case where the asker cannot be
 * expected to guess the vocabulary — they are asking precisely because they do
 * not know whether the answer is "hourly" or "nightly".
 */
const TERM_ALIASES: Readonly<Record<string, readonly string[]>> = {
    often: CADENCE,
    frequently: CADENCE,
    frequency: CADENCE,
    cadence: CADENCE,
    interval: CADENCE,
    schedule: CADENCE,
};

/** The term itself, plus any answer-vocabulary it stands in for. */
function termForms(term: string): readonly string[] {
    const aliases = TERM_ALIASES[term];
    return aliases ? [term, ...aliases] : [term];
}

/** Present as a whole word, in any of the term's forms. */
function matchesWord(haystack: string, term: string): boolean {
    return termForms(term).some((form) => containsWord(haystack, form));
}

/** Present at all, in any of the term's forms. */
function matchesLoosely(haystack: string, term: string): boolean {
    return termForms(term).some((form) => haystack.includes(form));
}

/** Earliest position of any of the term's forms, or -1. */
function firstIndexOf(haystack: string, term: string): number {
    let earliest = -1;
    for (const form of termForms(term)) {
        const at = haystack.indexOf(form);
        if (at >= 0 && (earliest < 0 || at < earliest)) earliest = at;
    }
    return earliest;
}

/**
 * A tie-break, bounded below half a point, so it separates candidates that are
 * otherwise level rather than reordering ones that are not.
 *
 * Measured 2026-09-02: two weight-6 prose conclusions came back exactly level
 * for "why not teams" — "Never Teams (protected APIs, Microsoft's review board,
 * metered billing, Copilot Memory GA)" and a 268-character sentence opening
 * "What would change my answer:" that reaches the word at character 61. Query
 * scoring cannot tell them apart, so the order fell out of corpus position,
 * which is no order at all. Both are genuine conclusions; only one is the
 * decision.
 *
 * Both signals are ones this file already believes and had never applied to
 * prose conclusions. **A decision states its subject up front** is why `around`
 * reads only the opening 300 characters of context. **Brevity is decisiveness**
 * is why a long assistant turn matching a whole-turn rule loses a point, and
 * why redo phrasings are length-gated at 140 characters.
 */
function focus(own: string, terms: readonly string[]): number {
    let earliest = Infinity;
    for (const term of terms) {
        const at = firstIndexOf(own, term);
        if (at >= 0 && at < earliest) earliest = at;
    }
    if (earliest === Infinity) return 0;
    const upFront = 1 - Math.min(earliest, 200) / 200;
    const brief = 1 - Math.min(own.length, 400) / 400;
    return ((upFront + brief) / 2) * 0.5;
}

/**
 * The two tiers of text a query is matched against, kept in one place so that
 * term weighting counts exactly what the scorer counts. Measuring frequency
 * over a different surface than the one being searched is the drift that the
 * dry-run bug was made of.
 */
function searchable(candidate: DecisionCandidate): { own: string; around: string } {
    return {
        // searchText, never text: see the field's own comment. Ranking reads the
        // widest text the candidate came from, so narrowing a citation for a
        // reader can never narrow what the query can find.
        own: candidate.searchText.toLowerCase(),
        // Only the OPENING of the context counts. A long assistant turn mentions
        // many things in passing — "thousands of teams" made a bare "yes" look
        // like a decision about Microsoft Teams. A proposal states its subject
        // up front.
        around: `${(candidate.context ?? "").slice(0, 300)} ${candidate.sessionTitle ?? ""}`.toLowerCase(),
    };
}

/**
 * How much each query term narrows the corpus, as inverse document frequency
 * scaled so the most selective term in the question weighs 1.
 *
 * Measured on the real corpus for "how often does the archive run": `run`
 * appears in 354 candidates, `often` (with its cadence forms) in 94, `archive`
 * in 14. Unweighted, every one of those was worth the same 8 points for a hit,
 * so the ranking was decided by the least informative word in the question —
 * which is how "yes run #1 past the red team" outranked the commit that
 * actually set the cadence.
 *
 * Standard IDF, deliberately: it needs no synonym table, no tuning, and no
 * judgement about which words matter, because the corpus answers that. A term
 * present in everything weighs nothing, which is the correct answer rather than
 * a convenient one.
 */
export function termWeights(candidates: readonly DecisionCandidate[], terms: readonly string[]): ReadonlyMap<string, number> {
    const df = new Map<string, number>(terms.map((t) => [t, 0]));
    for (const candidate of candidates) {
        const { own, around } = searchable(candidate);
        for (const term of terms) {
            if (matchesLoosely(own, term) || matchesLoosely(around, term)) df.set(term, (df.get(term) ?? 0) + 1);
        }
    }

    const total = candidates.length;
    if (total === 0) return new Map(terms.map((t) => [t, 1]));

    // Scaled against a FIXED reference, not against the most selective term in
    // the question. Normalising by the maximum was a real regression: for the
    // known-answer query "teams knowledge", `knowledge` appears in 6 candidates
    // and `teams` in 31, so max-scaling ruled a turn matching only "knowledge"
    // more relevant than "Never Teams." and took that eval from 12/12 to 11/12.
    //
    // The goal was never "rank by relative rarity" — it was "a word that matches
    // everything counts for nothing". So anything appearing in under ~5% of the
    // corpus is treated as fully selective, and only genuinely common words
    // decay. Measured here: `run` 356/3251 (11%) → 0.74, while `teams`,
    // `knowledge`, `archive` and the cadence forms all sit at 1.
    const SELECTIVE_SHARE = 0.05;
    const reference = Math.log(1 / SELECTIVE_SHARE);
    return new Map(
        terms.map((t) => {
            const idf = Math.log((total + 1) / ((df.get(t) ?? 0) + 1));
            return [t, Math.min(1, idf / reference)];
        }),
    );
}

export function scoreAgainstQuery(
    candidate: DecisionCandidate,
    terms: readonly string[],
    weights?: ReadonlyMap<string, number>,
): number {
    if (terms.length === 0) return candidate.score;

    const { own, around } = searchable(candidate);
    const weightOf = (term: string): number => weights?.get(term) ?? 1;

    // An alias-bearing term is not one more word to cover — it is the shape the
    // answer has to have. Ask "how often" and a decision containing no cadence
    // is not a weaker answer, it is not an answer. Measured: with weighting but
    // without this, rank 1 was "build the archive job", the most selective match
    // in the question and silent on the only part that made it a question.
    //
    // Checked against the decision's OWN words, never its surroundings. A
    // frequency is stated, not implied: allowing `around` to satisfy it kept
    // "build the archive job" at rank 1, because the session it happened in is
    // titled "Daily product ideas brainstorm" and `around` includes the session
    // title. A conversation called "Daily" says nothing about how often anything
    // runs.
    //
    // Narrow by construction: only the six keys in TERM_ALIASES trigger it, and a
    // query without one of them is scored exactly as before. Returning nothing is
    // an acceptable outcome here — this tool already prefers "either it was never
    // settled, or it was settled somewhere this cannot see" to a confident
    // irrelevance.
    for (const term of terms) {
        if (!(term in TERM_ALIASES)) continue;
        if (!matchesLoosely(own, term)) return 0;
    }

    // Weighted sums pay for the hit; plain counts decide coverage and the
    // all-terms bonus, which are about *how much of the question* was answered
    // rather than how selective its words were.
    let wordWeight = 0;
    let partWeight = 0;
    let aroundWeight = 0;
    let ownCount = 0;
    let matchedCount = 0;
    for (const term of terms) {
        const w = weightOf(term);
        if (matchesLoosely(own, term)) {
            if (matchesWord(own, term)) wordWeight += w;
            else partWeight += w;
            ownCount++;
            matchedCount++;
        } else if (matchesLoosely(around, term)) {
            aroundWeight += w;
            matchedCount++;
        }
    }
    if (matchedCount === 0) return 0;

    const coverage = matchedCount / terms.length;
    return (
        candidate.score * coverage +
        wordWeight * 8 + // the decision named it
        partWeight * 3 + // the letters are in there, inside something else
        aroundWeight * 1 + // something nearby said it
        (ownCount === terms.length ? 10 : 0) +
        focus(own, terms) // tie-break only, always below 0.5
    );
}

/**
 * Words a question is built from rather than about. Kept to function words and
 * interrogatives: nothing here can be the subject of a decision, whereas "use",
 * "teams" and "jira" can, so they are not in the list however common they are.
 *
 * "it" is deliberately absent, and the known-answer eval is why. With it filtered,
 * "set it up" ranked "set up a health check for the archiver" first — a different
 * decision that matches both surviving words. "it" is load-bearing in exactly the
 * imperative phrasings this extractor targets ("set it up", "push it", "ship it"),
 * so a pronoun that is filler in a sentence is a search term in a directive.
 */
const QUERY_FILLER = new Set([
    "the", "an", "and", "or", "but", "if", "so", "as",
    "is", "are", "was", "were", "be", "been", "being", "has", "have", "had",
    "do", "does", "did", "can", "could", "will", "would", "should", "shall", "must",
    "we", "us", "our", "you", "your", "they", "them", "their",
    "this", "that", "these", "those", "there", "here",
    "to", "of", "for", "on", "in", "at", "by", "with", "from", "about", "into", "over",
    "what", "when", "where", "how", "why", "which", "who", "whom", "whose",
    "not", "no", "any", "some",
]);

/**
 * Filler is dropped rather than merely down-weighted. Measured 2026-08-26:
 * "why not teams" ranked a commit body about a skill count above "Never Teams
 * (protected APIs, Microsoft's review board, metered billing, Copilot Memory
 * GA)", because long prose containing "why" and "not" scored two term hits
 * against the real answer's one. Coverage is a ratio, so a filler word does not
 * just add noise, it dilutes the subject.
 */
export function queryTerms(query: string): string[] {
    const all = query
        .toLowerCase()
        .split(/[^a-z0-9.+#-]+/i)
        .map((t) => t.trim())
        .filter((t) => t.length > 1);
    const subjects = all.filter((t) => !QUERY_FILLER.has(t));
    // A question made only of filler still has to search for something.
    return subjects.length > 0 ? subjects : all;
}
