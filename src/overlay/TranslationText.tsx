import { readingParagraphs } from "./readingParagraphs";
import { MathText, tokenizeMathText } from "./MathText";
import { splitInkTail } from "./streamingPacer";

// Preserve authored paragraphs and protected math/code; gently group plain prose.
export function translationParagraphs(
  text: string,
  streaming = false,
): string[] {
  const protectedRanges: [number, number][] = [];
  let offset = 0;
  for (const segment of tokenizeMathText(text)) {
    const raw = segment.kind === "text" ? segment.value : segment.raw;
    if (segment.kind === "math") protectedRanges.push([offset, offset + raw.length]);
    offset += raw.length;
  }
  for (const match of text.matchAll(/(`+|~{3,})[\s\S]*?\1/g)) {
    protectedRanges.push([match.index, match.index + match[0].length]);
  }
  const blocks: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/\r?\n[\t ]*\r?\n(?:[\t ]*\r?\n)*/g)) {
    if (protectedRanges.some(([a, b]) => match.index >= a && match.index < b)) continue;
    blocks.push(text.slice(start, match.index));
    start = match.index + match[0].length;
  }
  blocks.push(text.slice(start));
  const nonempty = blocks.filter(block => block.trim().length > 0);
  if (!streaming && nonempty.length === 1 && protectedRanges.length === 0) {
    return readingParagraphs(nonempty[0]);
  }
  return nonempty;
}

export function TranslationText({
  text,
  academic,
  streaming = false,
  inkTail = false,
  showStreamingOrb = false,
}: {
  text: string;
  academic: boolean;
  streaming?: boolean;
  inkTail?: boolean;
  showStreamingOrb?: boolean;
}) {
  const paragraphs = translationParagraphs(text, streaming);
  if (paragraphs.length === 0 && showStreamingOrb) {
    return (
      <div className="translation-paragraph">
        <span className="streaming-orb" aria-hidden="true" />
      </div>
    );
  }
  return (
    <>
      {paragraphs.map((paragraph, index) => {
        const isLast = index === paragraphs.length - 1;
        return (
          <div className="translation-paragraph" key={index}>
            <ReadingBlock
              text={paragraph}
              academic={academic}
              inkTail={inkTail && isLast}
              showStreamingOrb={showStreamingOrb && isLast}
            />
          </div>
        );
      })}
    </>
  );
}

function renderInlineWithInkTail(
  value: string,
  academic: boolean,
  inkTail: boolean,
  showStreamingOrb: boolean,
) {
  const orb = showStreamingOrb ? (
    <span className="streaming-orb" aria-hidden="true" />
  ) : null;
  if (!inkTail) {
    return (
      <>
        {academic ? <MathText text={value} /> : value}
        {orb}
      </>
    );
  }
  const { head, tail } = splitInkTail(value, 3);
  if (tail.length === 0) {
    return (
      <>
        {academic ? <MathText text={value} /> : value}
        {orb}
      </>
    );
  }
  const classes =
    tail.length === 3
      ? ["ink-tail-1", "ink-tail-2", "ink-tail-3"]
      : tail.length === 2
        ? ["ink-tail-1", "ink-tail-2"]
        : ["ink-tail-2"];
  return (
    <>
      {head ? (academic ? <MathText text={head} /> : head) : null}
      {tail.map((ch, idx) => (
        <span className={classes[idx]} key={idx}>
          {ch}
        </span>
      ))}
      {orb}
    </>
  );
}

function ReadingBlock({
  text,
  academic,
  inkTail,
  showStreamingOrb,
}: {
  text: string;
  academic: boolean;
  inkTail: boolean;
  showStreamingOrb: boolean;
}) {
  const render = (value: string, applyTail: boolean, applyOrb: boolean) =>
    renderInlineWithInkTail(value, academic, applyTail, applyOrb);
  // Only a complete, flat numbered list is eligible. Preserve prose, code,
  // multiline formulas and wrapped/nested source lists in their original form.
  const lines = text.split(/\r?\n/);
  const items = lines.map(line => /^(\d{1,3}[.)、])([\t ]+)(\S.*)$/u.exec(line));
  const numbered = items.length >= 2 && items.every((item, index) =>
    item !== null && Number.parseInt(item[1], 10) === index + 1,
  );
  if (!numbered || /[`~]|\$\$|\\\[|\\begin\{/u.test(text) ||
      lines.some(line => tokenizeMathText(line).some(segment =>
        segment.kind === "text" && /\$|\\[()]/u.test(segment.value),
      ))) return render(text, inkTail, showStreamingOrb);
  return <div className="translation-numbered-list" role="list">
    {items.map((item, index) => <div className="translation-list-item" role="listitem" key={index}>
      <span className="translation-list-marker">{item![1]}{item![2]}</span>
      <span className="translation-list-content">
        {render(
          item![3],
          inkTail && index === items.length - 1,
          showStreamingOrb && index === items.length - 1,
        )}
      </span>
    </div>)}
  </div>;
}
