// Minimal typings and loader for Square's Web Payments SDK (https://developer.squareup.com/docs/web-payments/overview).
// The card fields are an iframe hosted by Square, so card numbers never touch this site. All the site
// ever gets is a single-use token, which the backend turns into a card on file.

export interface SquareCard {
  attach(selector: string | HTMLElement): Promise<void>;
  tokenize(): Promise<{
    status: 'OK' | string;
    token?: string;
    errors?: Array<{ message: string }>;
  }>;
  destroy(): Promise<boolean>;
}

interface SquarePayments {
  card(): Promise<SquareCard>;
}

interface SquareGlobal {
  payments(applicationId: string, locationId: string): SquarePayments;
}

declare global {
  interface Window {
    Square?: SquareGlobal;
  }
}

const SDK_URLS = {
  production: 'https://web.squarecdn.com/v1/square.js',
  sandbox: 'https://sandbox.web.squarecdn.com/v1/square.js',
} as const;

let sdkLoad: Promise<SquareGlobal> | null = null;

function loadSdk(environment: keyof typeof SDK_URLS): Promise<SquareGlobal> {
  sdkLoad ??= new Promise<SquareGlobal>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SDK_URLS[environment];
    script.onload = () => (window.Square ? resolve(window.Square) : reject(new Error('Square SDK did not load')));
    script.onerror = () => {
      sdkLoad = null;
      script.remove();
      reject(new Error('Could not load the Square payment form'));
    };
    document.head.appendChild(script);
  });
  return sdkLoad;
}

/** Loads the SDK and mounts a card form into `container`. */
export async function attachSquareCard(
  square: { applicationId: string; locationId: string; environment: keyof typeof SDK_URLS },
  container: HTMLElement
): Promise<SquareCard> {
  const sdk = await loadSdk(square.environment);
  const card = await sdk.payments(square.applicationId, square.locationId).card();
  await card.attach(container);
  return card;
}
