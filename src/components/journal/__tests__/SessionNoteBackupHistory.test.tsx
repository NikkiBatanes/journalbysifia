import React from 'react';
import {act, fireEvent, render} from '@testing-library/react-native';
import SessionNoteBackupHistory from '../SessionNoteBackupHistory';

jest.mock('../../common/ThemedText', () => require('react-native').Text);

const older = {snapshotId: 'old', createdAt: '2026-11-01T08:10:00Z'};
const newest = {snapshotId: 'new', createdAt: '2026-11-20T10:24:00Z'};
const note = {title: 'Sunday reflection', date: '2026-10-30', photos: 2};

function setup() {
  const list = jest.fn().mockResolvedValue([older, newest]);
  const preview = jest.fn().mockResolvedValue(note);
  const restore = jest.fn();
  const page = render(<SessionNoteBackupHistory {...{list, preview, restore}} />);
  return {page, list, preview, restore};
}

it('previews an older version, preserves the selection after a conflict and restores a separate copy once', async () => {
  const {page, preview, restore} = setup();
  fireEvent.press(page.getByText('View recent backups'));
  await page.findByText(/Latest/);
  const choices = page.getAllByRole('button');
  expect(choices[0]).toHaveTextContent(/Latest/);
  fireEvent.press(choices[1]);
  expect(page.queryByText('Restore as a separate note')).toBeNull();
  fireEvent.changeText(page.getByLabelText('Backup recovery code'), 'test-code');
  fireEvent.press(page.getByText('Preview backup'));
  await page.findByText('Sunday reflection');
  expect(preview).toHaveBeenCalledWith('old', 'test-code');
  expect(restore).not.toHaveBeenCalled();
  restore.mockRejectedValueOnce(new Error('conflict'));
  fireEvent.press(page.getByText('Add missing note to this journal'));
  await page.findByText(/If you edited or deleted/);
  let finish!: () => void;
  restore.mockImplementationOnce(() => new Promise(resolve => {finish = () => resolve({added: true});}));
  const copy = page.getByText('Restore as a separate note');
  fireEvent.press(copy);
  fireEvent.press(copy);
  expect(restore.mock.calls).toEqual([['old', 'test-code', 'original'], ['old', 'test-code', 'copy']]);
  await act(async () => finish());
  expect(page.getByText(/Restored “Sunday reflection \(recovered copy\)”/)).toBeTruthy();
  expect(page.queryByLabelText('Backup recovery code')).toBeNull();
});

it('clears the code when leaving a version, shows empty history and allows failed requests to be retried', async () => {
  const {page, list, preview} = setup();
  list.mockRejectedValueOnce(new Error('transport detail'));
  fireEvent.press(page.getByText('View recent backups'));
  await page.findByText(/Couldn’t load/);
  fireEvent.press(page.getByText('View recent backups'));
  fireEvent.press(await page.findByText(/Latest/));
  fireEvent.changeText(page.getByLabelText('Backup recovery code'), 'bad');
  preview.mockRejectedValueOnce(new Error('private server detail'));
  fireEvent.press(page.getByText('Preview backup'));
  await page.findByText(/Couldn’t open/);
  expect(page.queryByText(/private server detail/)).toBeNull();
  fireEvent.press(page.getByText('Back to versions'));
  fireEvent.press(page.getByText(/Latest/));
  expect(page.getByLabelText('Backup recovery code').props.value).toBe('');
  fireEvent.press(page.getByText('Back to versions'));
  fireEvent.press(page.getByText('Close history'));
  list.mockResolvedValueOnce([]);
  fireEvent.press(page.getByText('View recent backups'));
  await page.findByText('No backups are available yet.');
});
