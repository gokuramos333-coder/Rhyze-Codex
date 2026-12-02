import { useSyncExternalStore, type AnchorHTMLAttributes } from 'react';

const routes = new Set(['/', '/gift-certificates', '/intro-offers']);
function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}
export function usePathname() {
  return useSyncExternalStore(subscribe, () => {
    const path = window.location.hash.slice(1);
    return routes.has(path) ? path : '/gift-certificates';
  });
}

export default function PreviewLink({ href = '/', onClick, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const included = routes.has(href);
  return <a {...props} href={included ? '#' + href : 'https://www.rhyzefitness.com' + href}
    target={included ? undefined : '_blank'} rel={included ? undefined : 'noopener noreferrer'}
    onClick={event => { onClick?.(event); if (included) window.scrollTo({ top: 0, behavior: 'instant' }); }} />;
}
