import {subscriberConnection} from '../journalSubscriberConnection';

const mockConfig = {SUPABASE_URL: '', isDevelopment: false};
jest.mock('../../config/environment', () => ({get ENV() {return mockConfig;}}));
jest.mock('../supabaseClient', () => ({supabase: {}}));

const owner = '550e8400-e29b-41d4-a716-446655440000';
const route = 'journal-cloud-subscriber-history';
const originalDev = __DEV__;
afterEach(() => {Object.assign(global, {__DEV__: originalDev});});

it.each([
  ['http://127.0.0.1:55321', true, true, 'journal-recovery-local'],
  ['http://127.0.0.1:55321', true, false, null],
  ['http://127.0.0.1:55321', false, true, null],
  ['http://127.0.0.1:8000', true, true, null],
  ['http://192.168.1.2:55321', true, true, null],
  ['https://journal-test.supabase.co/', false, false, 'journal-test'],
] as const)('validates %s with dev bundle %s and development settings %s', (url, dev, development, audience) => {
  Object.assign(global, {__DEV__: dev});
  Object.assign(mockConfig, {SUPABASE_URL: url, isDevelopment: development});
  if (audience === null) {
    expect(() => subscriberConnection(owner, route)).toThrow('Invalid Journal account or project');
  } else {
    expect(subscriberConnection(owner, route)).toMatchObject({
      audience, endpoint: url.replace(/\/$/, '') + '/functions/v1/' + route,
    });
  }
});
