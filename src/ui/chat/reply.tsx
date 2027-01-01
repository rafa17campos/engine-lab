import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * The model's text. Without its images, only what they are said to show: loading one would send its
 * address, which the model writes, to whatever site it names.
 */
export function Reply({ text }: { text: string }) {
  return (
    <Markdown remarkPlugins={[remarkGfm]} components={{
      a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>,
      img: ({ alt }) => <>{alt}</>,
    }}>{text}</Markdown>
  );
}
