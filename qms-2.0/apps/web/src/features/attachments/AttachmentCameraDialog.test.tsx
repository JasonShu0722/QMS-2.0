import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../i18n/Language';
import { AttachmentCameraDialog } from './AttachmentCameraDialog';
import { ProcessTraceScanner } from '../process-quality/ProcessTraceScanner';

// A portal can mount its children one render after its parent starts effects.
let mounted = false;
vi.mock('antd', async importOriginal => ({
  ...await importOriginal<typeof import('antd')>(),
  Modal: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => mounted ? <div>{children}{footer}</div> : null,
}));
afterEach(() => { mounted = false; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function camera(scanner = false) {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal('navigator', Object.create(navigator, { mediaDevices: { value: { getUserMedia } } }));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const dialog = () => <LanguageProvider>{scanner ? <ProcessTraceScanner onScan={vi.fn()} onClose={vi.fn()} />
    : <AttachmentCameraDialog onClose={vi.fn()} onConfirm={vi.fn()} />}</LanguageProvider>;
  const view = render(dialog());
  return { ...view, getUserMedia, stop, stream, show: () => { mounted = true; view.rerender(dialog()); } };
}
it('also waits for the scanner portal before requesting the camera', async () => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('BarcodeDetector', class { async detect() { return []; } });
  const view = camera(true);
  expect(view.getUserMedia).not.toHaveBeenCalled();
  view.show();
  await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
  view.unmount();
  expect(view.stop).toHaveBeenCalledOnce();
});
it('waits for the portal video and detaches its stream when closed', async () => {
  const view = camera();
  expect(view.getUserMedia).not.toHaveBeenCalled();
  view.show();
  await waitFor(() => expect(screen.getByRole('button', { name: /^拍\s*照$/ })).toBeEnabled());
  const video = view.container.querySelector('video')!;
  expect(video.srcObject).toBe(view.stream);
  view.unmount();
  expect(video.srcObject).toBeNull();
  expect(view.stop).toHaveBeenCalledOnce();
});
it('allows closing before the camera portal renders', () => {
  const view = camera();
  view.unmount();
  expect(view.getUserMedia).not.toHaveBeenCalled();
});
it('releases a late camera after returning to the form', async () => {
  const view = camera();
  let grant!: (stream: MediaStream) => void;
  view.getUserMedia.mockImplementation(() => new Promise(resolve => { grant = resolve; }));
  view.show();
  view.unmount();
  await act(async () => grant(view.stream));
  expect(view.stop).toHaveBeenCalledOnce();
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
});
it('offers file upload when camera permission is denied', async () => {
  const view = camera();
  view.getUserMedia.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
  view.show();
  expect(await screen.findByText(/相机不可用/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /^取\s*消$/ }));
  view.unmount();
});
