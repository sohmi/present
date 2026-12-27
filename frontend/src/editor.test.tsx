import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearCsrfTokenCache } from './lib/api';
import type { Block } from './lib/blocks';
import { MockApi, makeUser } from './test/mockApi';
import { renderApp } from './test/renderApp';

function installApi(mockApi: MockApi): void {
  vi.stubGlobal('fetch', mockApi.fetch);
}

function blockCards(): HTMLElement[] {
  const list = screen.getByRole('list', { name: 'Draft blocks' });
  return within(list)
    .getAllByRole('listitem')
    .filter((item) => (item.getAttribute('aria-label') ?? '').includes(' block: '));
}

function blockLabels(): string[] {
  return blockCards().map((item) => (item.getAttribute('aria-label') ?? '').split(' block:')[0]);
}

async function waitForBlockOrder(expected: string[]): Promise<void> {
  await waitFor(() => expect(blockLabels()).toEqual(expected));
}

describe('experience editor and preview', () => {
  beforeEach(() => {
    clearCsrfTokenCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearCsrfTokenCache();
  });

  it('adds, edits, reorders and removes blocks, publishes, and keeps the preview snapshot frozen', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [
        {
          id: 'exp-1',
          title: 'Team Warmup',
          description: 'Friday session',
        },
      ],
    });
    installApi(mockApi);
    renderApp(['/experiences/exp-1/editor']);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Team Warmup' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Not published yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    expect(screen.getByText('Your canvas is empty')).toBeInTheDocument();
    expect(screen.getByText(/add at least one block to publish/i)).toBeInTheDocument();

    // Add and configure a Welcome block.
    await user.click(screen.getByRole('button', { name: /add welcome/i }));
    await screen.findByRole('list', { name: 'Draft blocks' });
    const titleInput = await screen.findByLabelText(/^Title/);
    expect(titleInput).toHaveValue('Welcome');
    await user.clear(titleInput);
    await user.type(titleInput, 'Hello team');
    await user.type(screen.getByLabelText(/^Body/), 'Welcome aboard');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Block changes saved.');

    // Add and configure a Content block.
    await user.click(screen.getByRole('button', { name: /add content/i }));
    const contentTitle = await screen.findByLabelText(/^Title/);
    expect(contentTitle).toHaveValue('Content');
    await user.clear(contentTitle);
    await user.type(contentTitle, 'Agenda');
    await user.type(screen.getByLabelText(/^Body/), 'Session plan');
    await user.type(screen.getByLabelText(/^Image URL/), 'https://example.com/agenda.png');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Block changes saved.');

    // Add and configure a Poll block, exercising option add/remove.
    await user.click(screen.getByRole('button', { name: /add poll/i }));
    const questionInput = await screen.findByLabelText('Question');
    await user.clear(questionInput);
    await user.type(questionInput, 'Ready to start?');
    const optionOne = screen.getByLabelText('Option 1');
    const optionTwo = screen.getByLabelText('Option 2');
    await user.clear(optionOne);
    await user.type(optionOne, 'Absolutely');
    await user.clear(optionTwo);
    await user.type(optionTwo, 'Not sure');
    await user.click(screen.getByRole('button', { name: 'Add option' }));
    await user.type(screen.getByLabelText('Option 3'), 'Later');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Block changes saved.');

    expect(blockLabels()).toEqual(['Welcome', 'Content', 'Poll']);
    expect(mockApi.experiences[0].draft_version).toBe(7);
    expect(mockApi.experiences[0].blocks.map((block) => block.config)).toEqual([
      { title: 'Hello team', body: 'Welcome aboard' },
      {
        title: 'Agenda',
        body: 'Session plan',
        image_url: 'https://example.com/agenda.png',
      },
      { question: 'Ready to start?', options: ['Absolutely', 'Not sure', 'Later'] },
    ]);

    // Keyboard reorder: focus the Poll card and move it up twice with Arrow Up.
    screen.getByRole('listitem', { name: /Poll block:/ }).focus();
    await user.keyboard('{ArrowUp}');
    await waitForBlockOrder(['Welcome', 'Poll', 'Content']);

    screen.getByRole('listitem', { name: /Poll block:/ }).focus();
    await user.keyboard('{ArrowUp}');
    await waitForBlockOrder(['Poll', 'Welcome', 'Content']);

    // Visible Move down buttons move Poll back toward the end.
    await user.click(
      within(screen.getByRole('listitem', { name: /Poll block:/ })).getByRole('button', {
        name: 'Move poll block down',
      }),
    );
    await waitForBlockOrder(['Welcome', 'Poll', 'Content']);
    await user.click(
      within(screen.getByRole('listitem', { name: /Poll block:/ })).getByRole('button', {
        name: 'Move poll block down',
      }),
    );
    await waitForBlockOrder(['Welcome', 'Content', 'Poll']);
    expect(
      within(screen.getByRole('listitem', { name: /Welcome block:/ })).getByRole('button', {
        name: 'Move welcome block up',
      }),
    ).toBeDisabled();
    expect(
      within(screen.getByRole('listitem', { name: /Poll block:/ })).getByRole('button', {
        name: 'Move poll block down',
      }),
    ).toBeDisabled();

    const orderRequests = mockApi.requests.filter(
      (request) =>
        request.method === 'PUT' && request.path === '/api/v1/experiences/exp-1/blocks/order',
    );
    expect(orderRequests).toHaveLength(4);
    expect(orderRequests.map((request) => request.headers['if-match'])).toEqual([
      '7',
      '8',
      '9',
      '10',
    ]);
    expect(orderRequests[0].body).toEqual({
      block_ids: ['blk-1', 'blk-3', 'blk-2'],
    });
    expect(
      mockApi.requests
        .filter((request) => request.method === 'PUT')
        .every((request) => request.headers['x-csrf-token'] === 'csrf-token-1'),
    ).toBe(true);
    expect(mockApi.experiences[0].draft_version).toBe(11);

    // Publish revision 1.
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Published revision 1.')).toBeInTheDocument();
    expect(screen.getByText('Published revision 1')).toBeInTheDocument();
    const publishRequest = mockApi.requests.find(
      (request) => request.path === '/api/v1/experiences/exp-1/publish',
    );
    expect(publishRequest?.method).toBe('POST');
    expect(publishRequest?.headers['if-match']).toBe('11');
    const snapshotAfterPublish = mockApi.experiences[0].published_snapshot;
    expect(snapshotAfterPublish?.blocks.map((block) => block.type)).toEqual([
      'welcome',
      'content',
      'poll',
    ]);
    expect(mockApi.experiences[0].draft_version).toBe(12);

    // Edit the Welcome block, then delete the middle Content block.
    await user.click(screen.getByRole('listitem', { name: /Welcome block:/ }));
    const editTitle = await screen.findByLabelText(/^Title/);
    await user.clear(editTitle);
    await user.type(editTitle, 'Draft-only title');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Block changes saved.');

    await user.click(screen.getByRole('listitem', { name: /Content block:/ }));
    await user.click(screen.getByRole('button', { name: 'Remove block' }));
    expect(screen.getByText(/remaining blocks will close the gap/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm remove' }));
    await screen.findByText('Block removed.');
    await waitForBlockOrder(['Welcome', 'Poll']);
    expect(blockLabels()).toEqual(['Welcome', 'Poll']);
    expect(mockApi.experiences[0].draft_version).toBe(14);

    const deleteRequest = mockApi.requests.find((request) => request.method === 'DELETE');
    expect(deleteRequest?.path).toBe('/api/v1/blocks/blk-2');
    expect(deleteRequest?.headers['if-match']).toBe('13');
    expect(deleteRequest?.headers['x-csrf-token']).toBe('csrf-token-1');

    // The draft changed, but the stored and displayed published snapshot did not.
    expect(mockApi.experiences[0].draft_version).toBe(14);
    expect(mockApi.experiences[0].published_revision).toBe(1);
    expect(mockApi.experiences[0].published_snapshot).toEqual(snapshotAfterPublish);
    expect(mockApi.experiences[0].published_snapshot?.blocks[0].config).toEqual({
      title: 'Hello team',
      body: 'Welcome aboard',
    });

    await user.click(screen.getByRole('link', { name: 'Preview' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Team Warmup' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Published snapshot' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Draft' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { level: 2, name: 'Draft-only title' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Agenda' })).not.toBeInTheDocument();
    const draftTypes = Array.from(
      document.querySelectorAll('[data-preview-source] [data-block-type]'),
    ).map((node) => node.getAttribute('data-block-type'));
    expect(draftTypes).toEqual(['welcome', 'poll']);

    await user.click(screen.getByRole('button', { name: 'Published snapshot' }));
    expect(
      await screen.findByText(/viewing the published snapshot from revision 1/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Published snapshot' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Hello team' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Agenda' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Ready to start?' })).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Draft-only title' }),
    ).not.toBeInTheDocument();
    const publishedTypes = Array.from(
      document.querySelectorAll('[data-preview-source] [data-block-type]'),
    ).map((node) => node.getAttribute('data-block-type'));
    expect(publishedTypes).toEqual(['welcome', 'content', 'poll']);
  });

  it('adds, configures, validates, publishes and previews an emoji battle block', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [
        {
          id: 'exp-battle',
          title: 'Battle Draft',
          draft_version: 1,
        },
      ],
    });
    installApi(mockApi);
    renderApp(['/experiences/exp-battle/editor']);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Battle Draft' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/emoji battle block from the library/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /add emoji battle/i }));
    await screen.findByText('Emoji battle block added.');
    expect(screen.getByLabelText(/^Title/)).toHaveValue('Emoji battle');
    expect(screen.getByLabelText('Emoji 1')).toHaveValue('🔥');
    expect(screen.getByLabelText('Emoji 2')).toHaveValue('💧');
    const draftList = screen.getByRole('list', { name: 'Draft blocks' });
    const addedPreview = draftList.querySelector('[data-block-type="emoji_battle"]');
    expect(addedPreview).not.toBeNull();
    expect(addedPreview).toHaveTextContent('Emoji battle');
    expect(addedPreview).toHaveTextContent('🔥');
    expect(addedPreview).toHaveTextContent('💧');

    const emojiOne = screen.getByLabelText('Emoji 1');
    await user.clear(emojiOne);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Emoji 1 must not be blank.');

    fireEvent.change(emojiOne, { target: { value: '💧' } });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Emoji 2 duplicates emoji 1.');

    fireEvent.change(emojiOne, { target: { value: '🔥'.repeat(17) } });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Emoji 1 must be at most 16 characters.',
    );

    fireEvent.change(emojiOne, { target: { value: '⚡\u0007' } });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Emoji 1 must not contain control characters.',
    );
    expect(mockApi.requests.filter((request) => request.method === 'PATCH')).toHaveLength(0);

    const titleInput = screen.getByLabelText(/^Title/);
    await user.clear(titleInput);
    await user.type(titleInput, 'Friday clash');
    fireEvent.change(emojiOne, { target: { value: '🐱' } });
    fireEvent.change(screen.getByLabelText('Emoji 2'), { target: { value: '🐶' } });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Block changes saved.');

    const patchRequests = mockApi.requests.filter((request) => request.method === 'PATCH');
    expect(patchRequests).toHaveLength(1);
    expect(patchRequests[0].path).toMatch(/^\/api\/v1\/blocks\//);
    expect(patchRequests[0].body).toEqual({
      config: { title: 'Friday clash', emojis: ['🐱', '🐶'] },
    });
    expect(
      screen.getByRole('listitem', { name: /Emoji battle block: Friday clash/ }),
    ).toBeInTheDocument();
    const updatedPreview = draftList.querySelector('[data-block-type="emoji_battle"]');
    expect(updatedPreview).toHaveTextContent('Friday clash');
    expect(updatedPreview).toHaveTextContent('🐱');
    expect(updatedPreview).toHaveTextContent('🐶');

    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Published revision 1.')).toBeInTheDocument();
    expect(mockApi.experiences[0].published_snapshot?.blocks[0].config).toEqual({
      title: 'Friday clash',
      emojis: ['🐱', '🐶'],
    });

    await user.click(screen.getByRole('link', { name: 'Preview' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Battle Draft' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Friday clash' })).toBeInTheDocument();
    const previewBlocks = document.querySelectorAll(
      '[data-preview-source] [data-block-type="emoji_battle"]',
    );
    expect(previewBlocks).toHaveLength(1);
    expect(previewBlocks[0]).toHaveTextContent('🐱');
    expect(previewBlocks[0]).toHaveTextContent('🐶');
  });

  it('validates poll configuration client-side before saving', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [
        {
          id: 'exp-poll',
          title: 'Poll validation',
          draft_version: 1,
          blocks: [
            {
              id: 'blk-1',
              type: 'poll',
              position: 0,
              config: { question: 'Ready?', options: ['Yes', 'No'] },
            },
          ] satisfies Block[],
        },
      ],
    });
    installApi(mockApi);
    renderApp(['/experiences/exp-poll/editor']);

    const questionInput = await screen.findByLabelText('Question');
    expect(screen.getByRole('button', { name: 'Remove option 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove option 2' })).toBeDisabled();

    await user.clear(questionInput);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Poll question is required.');

    await user.type(questionInput, 'Ready?');
    await user.clear(screen.getByLabelText('Option 2'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Option 2 must not be blank.');

    await user.type(screen.getByLabelText('Option 2'), 'Yes');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Option 2 duplicates option 1.');
    expect(mockApi.requests.filter((request) => request.method === 'PATCH')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Add option' }));
    expect(screen.getByLabelText('Option 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove option 2' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Remove option 2' }));
    expect(screen.queryByLabelText('Option 3')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Option 2'), 'Maybe');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Block changes saved.');

    const patchRequests = mockApi.requests.filter((request) => request.method === 'PATCH');
    expect(patchRequests).toHaveLength(1);
    expect(patchRequests[0].path).toBe('/api/v1/blocks/blk-1');
    expect(patchRequests[0].headers['if-match']).toBe('1');
    expect(patchRequests[0].body).toEqual({
      config: { question: 'Ready?', options: ['Yes', 'Maybe'] },
    });
    expect(mockApi.experiences[0].draft_version).toBe(2);
    expect(mockApi.experiences[0].blocks[0].config).toEqual({
      question: 'Ready?',
      options: ['Yes', 'Maybe'],
    });
  });

  it('reloads the current draft after a stale edit and lets the host retry', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [
        {
          id: 'exp-stale',
          title: 'Original title',
          draft_version: 1,
          blocks: [
            {
              id: 'blk-1',
              type: 'welcome',
              position: 0,
              config: { title: 'Hello', body: 'Initial body' },
            },
          ] satisfies Block[],
        },
      ],
    });
    installApi(mockApi);
    renderApp(['/experiences/exp-stale/editor']);

    const titleInput = await screen.findByLabelText(/^Title/);
    expect(titleInput).toHaveValue('Hello');

    // Another tab/request renames the experience and edits the same block.
    const stored = mockApi.experiences[0];
    stored.title = 'Changed elsewhere';
    stored.draft_version = 2;
    stored.updated_at = '2026-01-01T00:05:00.000Z';
    if (stored.blocks[0].type === 'welcome') {
      stored.blocks[0].config = { title: 'Server title', body: 'Server body' };
    }

    await user.clear(titleInput);
    await user.type(titleInput, 'My stale edit');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /this experience changed in another tab or request/i,
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Changed elsewhere' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Draft v2')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText(/^Title/)).toHaveValue('Server title'));
    expect(screen.getByLabelText(/^Body/)).toHaveValue('Server body');
    expect(mockApi.experiences[0].draft_version).toBe(2);
    expect(mockApi.experiences[0].blocks[0].config).toEqual({
      title: 'Server title',
      body: 'Server body',
    });

    // Retrying uses the refreshed draft version.
    await user.clear(screen.getByLabelText(/^Title/));
    await user.type(screen.getByLabelText(/^Title/), 'Recovered edit');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Block changes saved.');

    const patchRequests = mockApi.requests.filter((request) => request.method === 'PATCH');
    expect(patchRequests).toHaveLength(2);
    expect(patchRequests.map((request) => request.headers['if-match'])).toEqual(['1', '2']);
    expect(patchRequests[1].body).toEqual({
      config: { title: 'Recovered edit', body: 'Server body' },
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mockApi.experiences[0].draft_version).toBe(3);
    expect(mockApi.experiences[0].blocks[0].config).toEqual({
      title: 'Recovered edit',
      body: 'Server body',
    });
  });

  it('shows a draft-only preview with published snapshot disabled before publishing', async () => {
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [
        {
          id: 'exp-preview',
          title: 'Preview me',
          description: 'Not published yet',
          blocks: [
            {
              id: 'blk-1',
              type: 'welcome',
              position: 0,
              config: { title: 'Still a draft', body: 'No snapshot exists yet.' },
            },
          ] satisfies Block[],
        },
      ],
    });
    installApi(mockApi);
    renderApp(['/experiences/exp-preview/preview']);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Preview me' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'No published snapshot yet. Publish from the editor to preview what participants will see.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Published snapshot' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Draft' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { level: 2, name: 'Still a draft' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to editor' })).toHaveAttribute(
      'href',
      '/experiences/exp-preview/editor',
    );
  });

  it('opens the editor from a dashboard card Edit link', async () => {
    const user = userEvent.setup();
    const mockApi = new MockApi({
      user: makeUser(),
      experiences: [{ id: 'exp-1', title: 'Dashboard to editor' }],
    });
    installApi(mockApi);
    const { router } = renderApp(['/dashboard']);

    const cardHeading = await screen.findByRole('heading', {
      level: 3,
      name: 'Dashboard to editor',
    });
    const card = cardHeading.closest('article');
    if (!card) {
      throw new Error('Experience card not found');
    }
    await user.click(within(card).getByRole('link', { name: 'Edit' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Dashboard to editor' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/experiences/exp-1/editor');
  });
});
