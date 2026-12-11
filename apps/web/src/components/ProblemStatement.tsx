import { Fragment, type ReactNode } from 'react';

function renderInline(text: string): ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code key={idx} className="inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

export function ProblemStatement({ markdown }: { markdown: string }) {
  const lines = markdown.split(/\r?\n/);

  return (
    <div className="statement-body">
      {lines.map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) {
          return <div key={idx} className="statement-spacer" />;
        }
        if (trimmed.startsWith('### ')) {
          return (
            <h4 key={idx} className="statement-heading">
              {renderInline(trimmed.slice(4))}
            </h4>
          );
        }
        if (trimmed.startsWith('- ')) {
          return (
            <div key={idx} className="statement-bullet">
              <span>•</span>
              <span>{renderInline(trimmed.slice(2))}</span>
            </div>
          );
        }
        return (
          <p key={idx} className="statement-para">
            {renderInline(trimmed)}
          </p>
        );
      })}
    </div>
  );
}
