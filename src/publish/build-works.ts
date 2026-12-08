import { createHash } from "crypto";
import type { NormalizedElement } from "../normalize/normalized-schema";
import { resolveTagIds } from "../scraping/shared/tag-vocabulary";
import { isConceptEntry } from "./work-fit";

export { MIN_CLUSTER_CONFIDENCE } from "../normalize/cluster-config";
import { MIN_CLUSTER_CONFIDENCE } from "../normalize/cluster-config";

export interface PublishedVariation {
  id: string;
  kind: "inline" | "standalone";
  name: string;
  description: string;
  differsBy: string[];
  /** Work id, set for standalone variants that have their own source page. */
  elementId?: string;
}

export interface PublishedWork {
  id: string;
  languageCode: "de" | "en";
  canonicalElementId: string;
  memberIds: string[];
  translationId: string | null;
  parentWorkId: string | null;
  parentConfidence: number | null;
  /**
   * The weakest confidence among the merge decisions that hold this work's
   * members together: the reviewed group confidence for curated merges, the
   * dedup pair score for automatic ones. `null` when nothing was merged
   * (single member). Weakest-link semantics: a chain A–B–C is as strong as
   * its weakest pair.
   */
  mergeConfidence: number | null;
  variations: PublishedVariation[];
}

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function digest(prefix: string, parts: string[]): string {
  return createHash("md5")
    .update([prefix, ...parts].join(":"))
    .digest("hex");
}

export function buildWorkId(
  languageCode: string,
  memberIds: string[]
): string {
  return `work:${digest("work", [languageCode, ...[...memberIds].sort()])}`;
}

function buildTranslationId(workIds: string[]): string {
  return `tr:${digest("translation", [...workIds].sort())}`;
}

function buildVariationId(workId: string, name: string): string {
  return `variation:${digest("variation", [workId, normalizeName(name)])}`;
}

function canonicalScore(element: NormalizedElement): number {
  const { normalized } = element;
  let score = 0;

  // Prefer improwiki: it carries the sidebar card fields and the longest
  // editorial text. learnimprov next, ircwiki last.
  if (element.sourceName === "improwiki") score += 100;
  else if (element.sourceName === "learnimprov") score += 60;
  else score += 30;

  if (normalized.howToPlay && normalized.howToPlay.steps.length > 0) {
    score += 40;
  }
  score += Math.min(30, normalized.description.length / 20);
  if (element.playerCountMin != null) score += 10;

  return score;
}

function pickCanonicalMember(
  members: NormalizedElement[]
): NormalizedElement {
  return [...members].sort((a, b) => {
    const diff = canonicalScore(b) - canonicalScore(a);
    if (diff !== 0) return diff;
    // Stable tie-breakers so the artifact does not change between runs.
    if (a.sourceName !== b.sourceName) {
      return a.sourceName.localeCompare(b.sourceName);
    }
    return a.identifier.localeCompare(b.identifier);
  })[0];
}

function dedupeVariations(
  members: NormalizedElement[],
  workId: string
): PublishedVariation[] {
  const byName = new Map<string, PublishedVariation>();

  for (const member of members) {
    for (const variation of member.normalized.variations) {
      const key = normalizeName(variation.name);
      if (!key) continue;

      const existing = byName.get(key);
      if (existing && existing.description.length >= variation.description.length) {
        continue;
      }

      byName.set(key, {
        id: buildVariationId(workId, variation.name),
        kind: "inline",
        name: variation.name,
        description: variation.description,
        differsBy: variation.differsBy,
      });
    }
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

interface UnionFind {
  find(id: string): string;
  union(a: string, b: string): void;
  groups(): Map<string, string[]>;
}

function createUnionFind(ids: Iterable<string>): UnionFind {
  const parent = new Map<string, string>();
  for (const id of ids) parent.set(id, id);

  function find(id: string): string {
    const root = parent.get(id) ?? id;
    if (root !== id) {
      const resolved = find(root);
      parent.set(id, resolved);
      return resolved;
    }
    parent.set(id, id);
    return id;
  }

  function union(a: string, b: string): void {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent.set(rootA, rootB);
  }

  function groups(): Map<string, string[]> {
    const result = new Map<string, string[]>();
    for (const id of parent.keys()) {
      const root = find(id);
      const list = result.get(root) ?? [];
      list.push(id);
      result.set(root, list);
    }
    return result;
  }

  return { find, union, groups };
}

function buildSameLanguageClusters(
  elements: NormalizedElement[],
  minConfidence: number,
  mergeGroups: { ids: string[]; confidence?: number }[] = [],
  separatePairs: Set<string> = new Set()
): NormalizedElement[][] {
  const byId = new Map(elements.map((element) => [element.identifier, element]));
  const unionFind = createUnionFind(byId.keys());

  // The normalized layer stores the raw source labels; resolve them once so
  // the concept/playable guard below compares canonical concepts.
  const conceptById = new Map<string, boolean>();
  const isConcept = (element: NormalizedElement): boolean => {
    const cached = conceptById.get(element.identifier);
    if (cached !== undefined) return cached;
    const value = isConceptEntry(resolveTagIds(element.tags ?? []).ids);
    conceptById.set(element.identifier, value);
    return value;
  };

  // Curated merge decisions seed the clustering: the reviewed pages are one
  // work even when their dedup confidence would keep them apart. The language
  // guard is still applied, so a bad entry cannot collapse a DE/EN pair.
  for (const group of mergeGroups) {
    const members = group.ids
      .map((id) => byId.get(id))
      .filter((element): element is NormalizedElement => Boolean(element));
    const first = members[0];
    if (!first) continue;
    for (const member of members) {
      if (member.languageCode !== first.languageCode) continue;
      unionFind.union(first.identifier, member.identifier);
    }
  }

  for (const element of elements) {
    for (const relation of element.relatedIdentifiers) {
      if ((relation.confidence ?? 0) < minConfidence) continue;

      const other = byId.get(relation.identifier);
      if (!other) continue;
      // Works are language-homogeneous; translations are a separate relation.
      if (other.languageCode !== element.languageCode) continue;
      // A glossary entry and a playable page with the same name are different
      // works even when the dedup confidence is high: the glossary page has no
      // instructions, the playable page has. Merging them published the
      // glossary entry with the playable page's roles.
      if (isConcept(element) !== isConcept(other)) continue;
      // A reviewed `separate` decision vetoes this machine pair, whatever
      // the current run scored it at.
      if (
        separatePairs.has(
          [element.identifier, relation.identifier].sort().join("|")
        )
      ) {
        continue;
      }

      unionFind.union(element.identifier, relation.identifier);
    }
  }

  return [...unionFind.groups().values()].map((ids) =>
    ids.map((id) => byId.get(id) as NormalizedElement)
  );
}

function buildTranslationGroups(
  works: { id: string; languageCode: string; memberIds: string[] }[],
  elementToWork: Map<string, string>,
  elements: NormalizedElement[]
): Map<string, string> {
  const workById = new Map(works.map((work) => [work.id, work]));
  const unionFind = createUnionFind(works.map((work) => work.id));
  const languagesByRoot = new Map<string, Set<string>>();
  for (const work of works) {
    languagesByRoot.set(work.id, new Set([work.languageCode]));
  }

  for (const element of elements) {
    const workId = elementToWork.get(element.identifier);
    if (!workId) continue;

    const targets = [
      element.translationLinkDeIdentifier,
      element.translationLinkEnIdentifier,
    ].filter((id): id is string => Boolean(id));

    for (const targetId of targets) {
      const otherWorkId = elementToWork.get(targetId);
      if (!otherWorkId || otherWorkId === workId) continue;

      const otherWork = workById.get(otherWorkId);
      if (!otherWork) continue;

      const rootA = unionFind.find(workId);
      const rootB = unionFind.find(otherWorkId);
      if (rootA === rootB) continue;

      const languagesA = languagesByRoot.get(rootA) as Set<string>;
      const languagesB = languagesByRoot.get(rootB) as Set<string>;
      // A translation group holds at most one work per language. Conflicting
      // links (two German works pointing at the same English one) are skipped
      // rather than merged into an ambiguous group.
      const overlaps = [...languagesA].some((lang) => languagesB.has(lang));
      if (overlaps) continue;

      unionFind.union(rootA, rootB);
      const merged = new Set([...languagesA, ...languagesB]);
      languagesByRoot.set(unionFind.find(rootA), merged);
    }
  }

  const translationIdByWork = new Map<string, string>();
  for (const ids of unionFind.groups().values()) {
    if (ids.length < 2) continue;

    const languages = new Set(ids.map((id) => workById.get(id)?.languageCode));
    if (languages.size < 2) continue;

    const translationId = buildTranslationId(ids);
    for (const id of ids) translationIdByWork.set(id, translationId);
  }

  return translationIdByWork;
}

const NAME_SEPARATORS = [" - ", "-", " – ", "–", ": ", ":"];

function remainderAfterParent(
  childName: string,
  parentName: string
): string | undefined {
  const child = normalizeName(childName);
  const parent = normalizeName(parentName);

  for (const separator of NAME_SEPARATORS) {
    const prefix = `${parent}${separator}`;
    if (!child.startsWith(prefix)) continue;
    const remainder = child.slice(prefix.length).trim();
    if (remainder.length > 0) return remainder;
  }

  return undefined;
}

/**
 * Links source pages that are variations of another element (for example
 * `Endowments-Crime Scene` → `Endowments`, `Freeze-Endowment` → `Freeze`).
 *
 * The rule is deliberately narrow: the child's name must start with the
 * parent's name plus a separator, and the remainder must match a variation
 * that the parent actually documents. Byte-similar names without that
 * evidence stay independent.
 */
function linkStandaloneVariants(
  works: {
    id: string;
    languageCode: string;
    name: string;
    memberNames: string[];
    variations: PublishedVariation[];
  }[]
): Map<string, { parentWorkId: string; confidence: number; remainder: string }> {
  const links = new Map<
    string,
    { parentWorkId: string; confidence: number; remainder: string }
  >();

  const byLanguage = new Map<string, typeof works>();
  for (const work of works) {
    const list = byLanguage.get(work.languageCode) ?? [];
    list.push(work);
    byLanguage.set(work.languageCode, list);
  }

  for (const candidates of byLanguage.values()) {
    for (const child of candidates) {
      let best:
        | {
            parentWorkId: string;
            confidence: number;
            remainder: string;
            parentNameLength: number;
          }
        | undefined;

      for (const parent of candidates) {
        if (parent.id === child.id) continue;

        for (const parentName of parent.memberNames) {
          const remainder = remainderAfterParent(child.name, parentName);
          if (!remainder) continue;

          const variationNames = parent.variations.map((variation) =>
            normalizeName(variation.name)
          );
          const matches = variationNames.some(
            (name) =>
              name === remainder ||
              name.includes(remainder) ||
              remainder.includes(name)
          );
          if (!matches) continue;

          // Prefer the most specific (longest) parent name.
          if (!best || parentName.length > best.parentNameLength) {
            best = {
              parentWorkId: parent.id,
              confidence: 1,
              remainder,
              parentNameLength: parentName.length,
            };
          }
        }
      }

      if (best) {
        links.set(child.id, {
          parentWorkId: best.parentWorkId,
          confidence: best.confidence,
          remainder: best.remainder,
        });
      }
    }
  }

  return links;
}

function mergeVariations(
  inline: PublishedVariation[],
  children: { workId: string; name: string; description: string; remainder: string }[]
): PublishedVariation[] {
  const result = new Map(
    inline.map((variation) => [normalizeName(variation.name), variation])
  );

  for (const child of children) {
    const childKey = normalizeName(child.name);
    // Remove inline variations that describe the same thing under a shorter
    // name (e.g. inline "Crime Scene" vs. the page "Endowments-Crime Scene").
    const remainderKey = normalizeName(child.remainder);
    for (const [key, variation] of result) {
      const variationKey = normalizeName(variation.name);
      if (variationKey.length === 0) {
        result.delete(key);
        continue;
      }
      if (
        key === childKey ||
        variationKey === remainderKey ||
        (remainderKey.length > 0 &&
          (remainderKey.includes(variationKey) ||
            variationKey.includes(remainderKey)))
      ) {
        result.delete(key);
      }
    }

    result.set(childKey, {
      id: child.workId,
      kind: "standalone",
      name: child.name,
      description: child.description,
      differsBy: [],
      elementId: child.workId,
    });
  }

  return [...result.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function buildWorks(
  elements: NormalizedElement[],
  options?: {
    minConfidence?: number;
    /**
     * Extra parent links from `review-overrides.json` (element level). Mapped to
     * works after clustering.
     */
    parentLinks?: { childElementId: string; parentElementId: string }[];
    /**
     * Reviewed work merges from `work-merges.json`. Every group becomes one
     * work, independent of the `relatedIdentifiers` confidence.
     */
    mergeGroups?: { ids: string[]; confidence?: number }[];
    /**
     * Reviewed separations from `work-merges.json` as unordered pair keys.
     * A reviewed `separate` vetoes the machine pair, so a re-scored
     * relatedIdentifier above the threshold can never re-merge the pair.
     */
    separatePairs?: Set<string>;
  }
): PublishedWork[] {
  const minConfidence = options?.minConfidence ?? MIN_CLUSTER_CONFIDENCE;
  const clusters = buildSameLanguageClusters(
    elements,
    minConfidence,
    options?.mergeGroups,
    options?.separatePairs
  );

  const elementToWork = new Map<string, string>();
  const works: (PublishedWork & {
    name: string;
    memberNames: string[];
    description: string;
  })[] = [];

  for (const cluster of clusters) {
    const languageCode = cluster[0].languageCode;
    const memberIds = cluster.map((member) => member.identifier);
    const id = buildWorkId(languageCode, memberIds);
    const canonical = pickCanonicalMember(cluster);

    // The work's merge confidence is the weakest link among the decisions
    // that hold the cluster together. A reviewed group is the authority for
    // every pair it covers: its confidence supersedes the machine score of
    // the same pair, so a reviewed merge never publishes as weaker than the
    // review that made it. Pairs the review did not cover keep their dedup
    // pair score. A single-member work merged nothing, so it carries `null`.
    const memberSet = new Set(memberIds);
    const reviewedPairConfidence = new Map<string, number>();
    for (const group of options?.mergeGroups ?? []) {
      const inCluster = group.ids.filter((mergedId) =>
        memberSet.has(mergedId)
      );
      for (let i = 0; i < inCluster.length; i++) {
        for (let j = i + 1; j < inCluster.length; j++) {
          const key = [inCluster[i], inCluster[j]].sort().join("|");
          reviewedPairConfidence.set(key, group.confidence ?? 1);
        }
      }
    }
    const pairConfidences: number[] = [];
    for (const member of cluster) {
      for (const relation of member.relatedIdentifiers) {
        if (
          relation.identifier === member.identifier ||
          !memberSet.has(relation.identifier)
        ) {
          continue;
        }
        const key = [member.identifier, relation.identifier].sort().join("|");
        pairConfidences.push(
          reviewedPairConfidence.get(key) ?? relation.confidence ?? 0
        );
      }
    }
    for (const conf of reviewedPairConfidence.values()) {
      pairConfidences.push(conf);
    }
    const mergeConfidence =
      cluster.length > 1
        ? pairConfidences.length > 0
          ? Math.min(...pairConfidences)
          : 1
        : null;

    for (const member of cluster) elementToWork.set(member.identifier, id);

    works.push({
      id,
      languageCode,
      canonicalElementId: canonical.identifier,
      memberIds: [...memberIds].sort(),
      translationId: null,
      parentWorkId: null,
      parentConfidence: null,
      mergeConfidence,
      variations: dedupeVariations(cluster, id),
      name: canonical.name,
      memberNames: [...new Set(cluster.map((member) => member.name))],
      description: canonical.normalized.description,
    });
  }

  const translationIds = buildTranslationGroups(
    works,
    elementToWork,
    elements
  );
  for (const work of works) {
    work.translationId = translationIds.get(work.id) ?? null;
  }

  const links = linkStandaloneVariants(works);

  // Enforce a single level: a work that is itself a variant cannot become a
  // parent. This keeps the relation acyclic regardless of iteration order.
  const childIds = new Set(links.keys());
  for (const [childWorkId, link] of [...links]) {
    if (childIds.has(link.parentWorkId)) {
      links.delete(childWorkId);
    }
  }

  for (const [childWorkId, link] of links) {
    const child = works.find((work) => work.id === childWorkId);
    const parent = works.find((work) => work.id === link.parentWorkId);
    if (!child || !parent) continue;
    // Keep the relation one level deep so the artifact cannot contain cycles.
    if (parent.parentWorkId) continue;

    child.parentWorkId = parent.id;
    child.parentConfidence = link.confidence;
  }

  for (const link of options?.parentLinks ?? []) {
    const childWorkId = elementToWork.get(link.childElementId);
    const parentWorkId = elementToWork.get(link.parentElementId);
    if (!childWorkId || !parentWorkId || childWorkId === parentWorkId) continue;

    const child = works.find((work) => work.id === childWorkId);
    const parent = works.find((work) => work.id === parentWorkId);
    if (!child || !parent || child.parentWorkId) continue;

    child.parentWorkId = parent.id;
    child.parentConfidence = 1;
    links.set(child.id, {
      parentWorkId: parent.id,
      confidence: 1,
      remainder: normalizeName(child.name),
    });
  }

  for (const parent of works) {
    const children = works
      .filter((work) => work.parentWorkId === parent.id)
      .map((work) => {
        const remainder =
          links.get(work.id)?.remainder ?? normalizeName(work.name);
        return {
          workId: work.id,
          name: work.name,
          description: work.description,
          remainder,
        };
      });

    if (children.length === 0) continue;
    parent.variations = mergeVariations(parent.variations, children);
  }

  return works
    .map(
      ({
        name: _name,
        memberNames: _memberNames,
        description: _description,
        ...work
      }) => work
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}
