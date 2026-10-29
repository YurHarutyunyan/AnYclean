import { FavouriteHeart } from '@/components/FavouriteHeart';
import { PreferredCleaner } from '@/components/PreferredCleaner';
import { api } from '@/lib/api';
import { render } from '@/test/render';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${Object.values(o).join(' ')}` : key),
    i18n: { language: 'en' },
  }),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/haptics', () => ({ selectionFeedback: jest.fn() }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { favourites: jest.fn(), addFavourite: jest.fn(), removeFavourite: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;
const anna = { id: 1, name: 'Anna', rating: 4.8 };
const mariam = { id: 2, name: 'Mariam', rating: 4.5 };

describe('PreferredCleaner', () => {
  it('shows nothing without favourites', async () => {
    const screen = await render(<PreferredCleaner favourites={[]} value={null} onChange={jest.fn()} />);
    expect(screen.text()).toBe('');
  });

  it('lists the favourites and "any", and tells what a pick does', async () => {
    const onChange = jest.fn();
    const screen = await render(<PreferredCleaner favourites={[anna, mariam]} value={null} onChange={onChange} />);
    expect(screen.text()).toContain('Anna');
    expect(screen.text()).toContain('Mariam');
    expect(screen.text()).toContain('favourites.any');
    expect(screen.text()).not.toContain('favourites.hint');
    await screen.pressText('Mariam');
    expect(onChange).toHaveBeenCalledWith(2);
    const picked = await render(<PreferredCleaner favourites={[anna, mariam]} value={1} onChange={onChange} />);
    expect(picked.text()).toContain('favourites.hint');
    await picked.pressText('favourites.any');
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});

describe('FavouriteHeart', () => {
  it('adds the cleaner, then removes her again', async () => {
    mocked.favourites.mockResolvedValue([]);
    mocked.addFavourite.mockResolvedValue([anna]);
    mocked.removeFavourite.mockResolvedValue([]);
    const screen = await render(<FavouriteHeart cleaner={anna} />);
    expect(screen.text()).toContain('favourites.askAgain');
    await screen.press('favourites.add Anna');
    expect(mocked.addFavourite).toHaveBeenCalledWith(1);
    expect(screen.text()).toContain('favourites.isFavourite');
    await screen.press('favourites.remove Anna');
    expect(mocked.removeFavourite).toHaveBeenCalledWith(1);
    expect(screen.has('favourites.add Anna')).toBe(true);
  });

  it('shows no heart when the list cannot be loaded', async () => {
    mocked.favourites.mockRejectedValue(new Error('offline'));
    const screen = await render(<FavouriteHeart cleaner={anna} />);
    expect(screen.has('favourites.add Anna')).toBe(false);
  });
});
