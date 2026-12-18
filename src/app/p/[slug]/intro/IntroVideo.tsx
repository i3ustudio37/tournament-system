'use client';

import { useState } from 'react';
import { Button } from '@/ds';
import styles from './intro.module.css';

export function IntroVideo({ videoId }: { videoId: string }) {
  const [playing, setPlaying] = useState(false);
  return <div className={styles.video}>
    {playing ? <iframe src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1`}
      title="YouTube 影片" allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin" />
      : <Button iconLeft="play" variant="ink" size="lg" onClick={() => setPlaying(true)}>播放影片</Button>}
  </div>;
}
