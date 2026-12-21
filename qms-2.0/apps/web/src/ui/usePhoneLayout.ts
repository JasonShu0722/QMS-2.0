import { useCallback, useMemo, useSyncExternalStore } from 'react';

export function usePhoneLayout(maxWidth = 576) {
  const media = useMemo(() => window.matchMedia('(max-width: ' + maxWidth + 'px)'), [maxWidth]);
  const subscribe = useCallback((onChange: () => void) => {
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [media]);
  return useSyncExternalStore(subscribe, () => media.matches);
}
