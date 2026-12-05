import { visibilityPresentation } from '../../src/utils/visibilityPresentation';

it('treats unsupported legacy visibility as private', () => {
  expect(visibilityPresentation('friends')).toEqual({ label: '仅自己可见', shortLabel: '仅自己', icon: 'lock-closed-outline' });
  expect(visibilityPresentation('private').label).toBe('仅自己可见');
  expect(visibilityPresentation('public').label).toBe('公开可见');
});
