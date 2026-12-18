import type { ReactNode } from 'react';
import { introOwnerMediaPath, type IntroContent as Document, type IntroNode } from '@/lib/intro/content';
import { IntroVideo } from './IntroVideo';
import styles from './intro.module.css';

export function IntroContent({ content, code, ownerId }: { content: Document; code: string; ownerId?: string }) {
  if (content.blocks.length === 0) return null;
  const mediaPath = (assetId: string) => ownerId ? introOwnerMediaPath(ownerId, assetId) : `/p/${code}/intro/media/${assetId}`;

  function render(node: IntroNode, key: number): ReactNode {
    switch (node.type) {
      case 'text': return <span key={key}>{node.text}</span>;
      case 'br': return <br key={key} />;
      case 'image': return <figure key={key}>
        {/* The revocable, same-origin image route must bypass the Next image cache. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={mediaPath(node.assetId)} alt={node.alt} decoding="async" loading="lazy" />
      </figure>;
      case 'youtube': return <IntroVideo key={key} videoId={node.videoId} />;
      case 'link': return <a key={key} href={node.href} rel="noopener noreferrer nofollow" target="_blank">{node.children.map(render)}</a>;
      case 'table': return <div key={key} className={styles.contentTable} role="region" aria-label="表格" tabIndex={0}>
        <table><tbody>{node.children.map(render)}</tbody></table>
      </div>;
      case 'paragraph': return <p key={key}>{node.children.map(render)}</p>;
      default: {
        const Tag = node.type;
        return <Tag key={key}>{node.children.map(render)}</Tag>;
      }
    }
  }

  return <section className={styles.introContent} aria-label="宣傳與活動">{content.blocks.map(render)}</section>;
}
