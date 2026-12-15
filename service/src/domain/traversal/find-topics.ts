import { contentWords } from "../../shared/words";

export type TopicCandidate = { id: string; topic: string; brief: string; depth: number };
export type TopicMatch = TopicCandidate & { score: number };

// The lessons of one map that best match a free-text query (MCP `find_lesson`, C157). Pure and cheap - one map holds
// at most MAX_NODES_PER_RUN topics - so no index and no LLM call. A word in the TOPIC counts three times a word in the
// brief, and the whole query appearing inside the topic counts most; ties go to the shallower (broader) lesson.
export function findTopics(candidates: readonly TopicCandidate[], query: string, limit: number): TopicMatch[] {
  const wanted = new Set(contentWords(query));
  const phrase = query.trim().toLowerCase();
  if (wanted.size === 0 && phrase === "") return [];
  return candidates
    .map((candidate) => {
      const inTopic = contentWords(candidate.topic).filter((word) => wanted.has(word)).length;
      const inBrief = contentWords(candidate.brief).filter((word) => wanted.has(word)).length;
      const exact = phrase !== "" && candidate.topic.toLowerCase().includes(phrase) ? 5 : 0;
      return { ...candidate, score: exact + 3 * inTopic + inBrief };
    })
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score || a.depth - b.depth)
    .slice(0, Math.max(0, limit));
}
