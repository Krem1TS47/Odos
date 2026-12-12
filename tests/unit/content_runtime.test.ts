import { describe, expect, it, vi } from 'vitest';

// The native browser test exercises execution of the real packaged files. This checks
// the listener's responses when injection fails or two run requests arrive together.
vi.mock('../../extension/src/content/submittedJobGuard', () => ({ installSubmittedJobGuard: vi.fn() }));

describe('On-demand application runtime', () => {
  it('stays passive during detection, retries a failed injection and starts only one run for competing requests', async () => {
    document.body.innerHTML = '<form id="application"><label>Full name<input name="full_name"></label><label>Email<input type="email"></label><label>Website<input name="website"></label></form>';
    await import('../../extension/src/content/index');
    const registered = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)![0];
    const send = (type: string) => new Promise<{ success: boolean; status?: string; error?: string }>(resolve => registered({ type }, {}, resolve));
    const worker = vi.mocked(chrome.runtime.sendMessage);
    expect(worker.mock.calls).toEqual([[{ type: 'GET_REDIRECTED_SUBMISSION' }]]);
    worker.mockClear();
    expect((await send('GET_DETECTION')).success).toBe(true);
    expect(worker).not.toHaveBeenCalled();

    worker.mockResolvedValueOnce({ success: false, error: 'Frame is unavailable' });
    expect(await send('RUN_ODOS')).toEqual({ success: false, error: 'Frame is unavailable' });
    const start = vi.fn().mockResolvedValue('Application ready');
    worker.mockImplementationOnce(async () => {
      await Promise.resolve();
      Object.assign(window, {
        OdosApplication: { ApplicationRun: class { start = start } },
        OdosReview: { ReviewPanelController: class {} }
      });
      return { success: true };
    });
    const [first, second] = await Promise.all([send('RUN_ODOS'), send('RUN_ODOS')]);
    expect(first).toEqual({ success: true, status: 'Application ready' });
    expect(second.status).toMatch(/already working/);
    expect(start).toHaveBeenCalledTimes(1);
    expect(worker.mock.calls).toEqual([[{ type: 'LOAD_APPLICATION_RUNTIME' }], [{ type: 'LOAD_APPLICATION_RUNTIME' }]]);
  });
});
