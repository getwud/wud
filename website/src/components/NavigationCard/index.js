import React from 'react';
import Link from '@docusaurus/Link';
import { Icon, addCollection } from '@iconify/react';
import mdiIcons from '@iconify-json/mdi/icons.json';
import styles from './styles.module.css';

addCollection(mdiIcons);

function toIconifyName(icon) {
  if (!icon) return '';
  if (icon.includes(':')) return icon;
  return `mdi:${icon.replace(/^mdi-/, '')}`;
}

export function NavigationGrid({ children }) {
  return <div className={styles.navigationGrid}>{children}</div>;
}

export function NavigationCard({ icon, title, href, description }) {
  return (
    <Link to={href} className={styles.card}>
      <div className={styles.iconWrapper}>
        <Icon icon={toIconifyName(icon)} className={styles.icon} aria-hidden="true" />
      </div>
      <div className={styles.content}>
        <div className={styles.header}>
          <h3 className={styles.title}>{title}</h3>
          <span className={styles.arrow}>→</span>
        </div>
        {description && <p className={styles.description}>{description}</p>}
      </div>
    </Link>
  );
}

export default NavigationCard;
