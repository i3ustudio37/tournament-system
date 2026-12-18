'use client';

import { Icon } from '@/ds';
import { usePhoneChrome } from './PhoneChrome';
import styles from './phone.module.css';

/**
 * 浮動鈴鐺：在左下角、分頁列上方，只有已加入且有未讀公告時出現。點了打開未讀公告列表，
 * 關掉列表就記為已讀、鈴鐺消失。
 */
export function PhoneBell() {
  const { hasUnread, openUnread } = usePhoneChrome();

  if (!hasUnread) return null;

  return (
    <button type="button" className={styles.bell} data-phone-bell aria-label="新公告" onClick={openUnread}>
      <Icon name="5071-bell" size={22} />
    </button>
  );
}
