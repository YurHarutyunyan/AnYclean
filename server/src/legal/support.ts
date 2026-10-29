// The support page the app stores link to: how to get help, plus contact details from the environment.
import { html } from 'hono/html';

import { privacy } from './privacy';
import { LANGUAGE_NAMES, LEGAL_LANGUAGES, STYLE, text } from './render';
import { terms } from './terms';

type Lang = (typeof LEGAL_LANGUAGES)[number];

type SupportText = {
  title: string;
  intro: string;
  /** [heading, steps] pairs. */
  help: [string, string[]][];
  contact: string;
  email: string;
  phone: string;
  hours: string;
  soon: string;
  response: string;
};

export const SUPPORT_TITLES: Record<Lang, string> = {
  hy: 'Օգնություն և կապ',
  ru: 'Помощь и контакты',
  en: 'Help and contact',
};

const COPY: Record<Lang, SupportText> = {
  en: {
    title: SUPPORT_TITLES.en,
    intro: 'Havaqarar is a home-cleaning service in Yerevan. Here is how to get help.',
    help: [
      [
        'A problem with an order',
        [
          'Open the order in the app (Orders) to see its status and the cleaner assigned.',
          'If the cleaner is late, did not come, or something went wrong with the cleaning, contact us with the order number shown in the app.',
          'If you paid by card and were charged wrongly, write to us with the order number.',
        ],
      ],
      [
        'Changing or cancelling an order',
        [
          'Open the order in the app and choose to move it to another time or to cancel it.',
          'The terms of service say when a cancellation is free. If the app no longer lets you change the order, contact us.',
        ],
      ],
      [
        'Deleting your account',
        [
          'In the app open Account, scroll to the bottom and tap "Delete account", then confirm.',
          'Your name, phone number, sessions, photos and repeat bookings are deleted straight away. If a cleaner is on the way or working, you can delete the account once that order is finished.',
          'You can also ask us to delete it using the contact details below.',
        ],
      ],
    ],
    contact: 'How to reach us',
    email: 'Email',
    phone: 'Phone',
    hours: 'Hours',
    soon: 'Contact details are coming soon. Until then, use the order screens in the app.',
    response: 'We read every message and answer as soon as we can, usually within our working hours.',
  },
  ru: {
    title: SUPPORT_TITLES.ru,
    intro: 'Havaqarar: уборка квартир в Ереване. Вот как получить помощь.',
    help: [
      [
        'Проблема с заказом',
        [
          'Откройте заказ в приложении (Заказы): там его статус и назначенная уборщица.',
          'Если уборщица опаздывает, не пришла или уборка прошла плохо, свяжитесь с нами и назовите номер заказа из приложения.',
          'Если оплата картой прошла неверно, напишите нам с номером заказа.',
        ],
      ],
      [
        'Изменить или отменить заказ',
        [
          'Откройте заказ в приложении и выберите перенос на другое время или отмену.',
          'В условиях использования написано, когда отмена бесплатна. Если приложение больше не даёт изменить заказ, свяжитесь с нами.',
        ],
      ],
      [
        'Удалить аккаунт',
        [
          'В приложении откройте «Аккаунт», прокрутите вниз, нажмите «Удалить аккаунт» и подтвердите.',
          'Имя, номер телефона, сессии, фото и повторяющиеся заказы удаляются сразу. Пока уборщица едет к вам или работает, аккаунт можно удалить после завершения этого заказа.',
          'Также можно попросить нас удалить аккаунт по контактам ниже.',
        ],
      ],
    ],
    contact: 'Как с нами связаться',
    email: 'Эл. почта',
    phone: 'Телефон',
    hours: 'Часы работы',
    soon: 'Контакты скоро появятся. А пока пользуйтесь экранами заказов в приложении.',
    response: 'Мы читаем каждое сообщение и отвечаем как можно скорее, обычно в рабочие часы.',
  },
  hy: {
    title: SUPPORT_TITLES.hy,
    intro: 'Հավաքարարը տան մաքրման ծառայություն է Երևանում։ Ահա թե ինչպես ստանալ օգնություն։',
    help: [
      [
        'Խնդիր պատվերի հետ',
        [
          'Բացեք պատվերը հավելվածում (Պատվերներ)՝ կտեսնեք կարգավիճակը և նշանակված մաքրուհուն։',
          'Եթե մաքրուհին ուշանում է, չի եկել կամ մաքրումը լավ չի անցել, կապվեք մեզ հետ՝ նշելով հավելվածում երևացող պատվերի համարը։',
          'Եթե քարտով վճարումը սխալ է անցել, գրեք մեզ պատվերի համարով։',
        ],
      ],
      [
        'Պատվերի փոփոխում կամ չեղարկում',
        [
          'Բացեք պատվերը հավելվածում և ընտրեք այլ ժամի տեղափոխումը կամ չեղարկումը։',
          'Օգտագործման պայմաններում գրված է, թե երբ է չեղարկումն անվճար։ Եթե հավելվածն այլևս թույլ չի տալիս փոխել պատվերը, կապվեք մեզ հետ։',
        ],
      ],
      [
        'Հաշվի ջնջում',
        [
          'Հավելվածում բացեք «Հաշիվ», իջեք ներքև, սեղմեք «Ջնջել հաշիվը» և հաստատեք։',
          'Անունը, հեռախոսահամարը, սեսիաները, լուսանկարները և կրկնվող պատվերները ջնջվում են անմիջապես։ Եթե մաքրուհին ճանապարհին է կամ աշխատում է, հաշիվը կարելի է ջնջել այդ պատվերի ավարտից հետո։',
          'Կարող եք նաև խնդրել մեզ ջնջել այն ստորև նշված կոնտակտներով։',
        ],
      ],
    ],
    contact: 'Ինչպես կապվել մեզ հետ',
    email: 'Էլ. փոստ',
    phone: 'Հեռախոս',
    hours: 'Աշխատանքային ժամեր',
    soon: 'Կոնտակտային տվյալները շուտով կհայտնվեն։ Մինչ այդ օգտվեք հավելվածի պատվերների էկրաններից։',
    response:
      'Մենք կարդում ենք յուրաքանչյուր հաղորդագրություն և պատասխանում ենք հնարավորինս շուտ, սովորաբար աշխատանքային ժամերին։',
  },
};

/** Contact details from SUPPORT_EMAIL, SUPPORT_PHONE and SUPPORT_HOURS; only the ones that are set. */
export function supportContacts(env: NodeJS.ProcessEnv = process.env) {
  const clean = (v: string | undefined) => v?.trim() || undefined;
  return { email: clean(env.SUPPORT_EMAIL), phone: clean(env.SUPPORT_PHONE), hours: clean(env.SUPPORT_HOURS) };
}

export function renderSupport(lang: Lang) {
  const c = COPY[lang];
  const { email, phone, hours } = supportContacts();
  const hasContact = Boolean(email || phone);
  // Only a plain address or number becomes a link; anything else is shown as text.
  const mailOk = email && /^[^\s<>"'@]+@[^\s<>"'@]+$/.test(email);
  const telHref = phone ? phone.replace(/[^\d+]/g, '') : '';
  return html`<!doctype html>
    <html lang="${lang}">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${c.title} · Havaqarar</title>
        ${STYLE}
      </head>
      <body>
        <main>
          <nav>
            ${LEGAL_LANGUAGES.map(
              (l) =>
                html`<a
                  href="/support?lang=${l}"
                  class="${l === lang ? 'on' : ''}"
                  hreflang="${l}"
                  lang="${l}"
                  aria-current="${l === lang ? 'page' : 'false'}"
                  >${LANGUAGE_NAMES[l]}</a
                >`,
            )}
          </nav>
          <h1>${c.title}</h1>
          <p>${c.intro}</p>
          ${c.help.map(
            ([heading, steps]) => html`<h2>${heading}</h2>
              <ul>
                ${steps.map((step) => html`<li>${text(step)}</li>`)}
              </ul>`,
          )}
          <h2>${c.contact}</h2>
          ${hasContact || hours
            ? html`<ul>
                ${email
                  ? html`<li>${c.email}: ${mailOk ? html`<a href="mailto:${email}">${email}</a>` : email}</li>`
                  : ''}
                ${phone
                  ? html`<li>${c.phone}: ${telHref ? html`<a href="tel:${telHref}">${phone}</a>` : phone}</li>`
                  : ''}
                ${hours ? html`<li>${c.hours}: ${hours}</li>` : ''}
              </ul>`
            : ''}
          ${hasContact ? '' : html`<p><mark>${c.soon}</mark></p>`}
          <p>${c.response}</p>
          <footer>
            <a href="/legal/privacy?lang=${lang}">${privacy[lang].title}</a> ·
            <a href="/legal/terms?lang=${lang}">${terms[lang].title}</a>
          </footer>
        </main>
      </body>
    </html>`;
}
