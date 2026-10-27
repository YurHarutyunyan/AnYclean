import en from '../../i18n/en.json';
import hy from '../../i18n/hy.json';
import ru from '../../i18n/ru.json';

// When automatic dispatch finds nobody (or a cleaner cancels), the order screen shows status.searching.manualText.
describe('manual search wording', () => {
  it.each([
    ['en', en, /operator will call/i],
    ['ru', ru, /Оператор позвонит/],
    ['hy', hy, /Օպերատորը կզանգի/],
  ])('%s says an operator will call the number on the order', (_lang, texts, pattern) => {
    const text = texts.status.searching.manualText;
    expect(text).toMatch(pattern);
    expect(text).not.toMatch(/dispatcher|диспетчер|դիսպետչեր/i);
  });
});
