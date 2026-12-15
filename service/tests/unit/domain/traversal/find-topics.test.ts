import { describe, expect, it } from "vitest";
import { findTopics } from "../../../../src/domain/traversal/find-topics";

const nodes = [
  { id: "a", topic: "Photosynthesis", brief: "How plants make food from light", depth: 0 },
  { id: "b", topic: "Light-dependent reactions", brief: "Water splitting, ATP and NADPH", depth: 1 },
  { id: "c", topic: "Calvin cycle", brief: "Carbon fixation by Rubisco", depth: 1 },
  { id: "d", topic: "Rubisco kinetics", brief: "Why the enzyme is slow", depth: 2 },
];

describe("findTopics (C157)", () => {
  it("ranks topic words above brief words, and the whole phrase in a topic highest", () => {
    expect(findTopics(nodes, "rubisco", 5).map((m) => m.id)).toEqual(["d", "c"]);
    expect(findTopics(nodes, "calvin cycle", 5)[0]?.id).toBe("c");
  });

  it("breaks ties towards the broader (shallower) lesson and honours the limit", () => {
    expect(findTopics(nodes, "light", 1).map((m) => m.id)).toEqual(["b"]);
  });

  it("returns nothing for no match or an empty query", () => {
    expect(findTopics(nodes, "quantum chromodynamics", 5)).toEqual([]);
    expect(findTopics(nodes, "   ", 5)).toEqual([]);
  });
});
