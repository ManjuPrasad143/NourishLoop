import { createCorsOriginValidator } from './cors-origin';

describe('createCorsOriginValidator', () => {
  const validate = (frontendUrls: string | undefined, origin?: string) => {
    const callback = jest.fn();
    createCorsOriginValidator(frontendUrls)(origin, callback);
    return callback;
  };

  it('allows the production Vercel origin alongside configured origins', () => {
    const callback = validate(
      'https://nourishloop-web.onrender.com',
      'https://nourish-loop-brown.vercel.app',
    );

    expect(callback).toHaveBeenCalledWith(null, true);
  });

  it('allows configured origins after trimming trailing slashes', () => {
    const callback = validate(
      'https://nourishloop-web.onrender.com/',
      'https://nourishloop-web.onrender.com',
    );

    expect(callback).toHaveBeenCalledWith(null, true);
  });

  it('does not error or allow unknown origins', () => {
    const callback = validate(
      'https://nourishloop-web.onrender.com',
      'https://untrusted.example',
    );

    expect(callback).toHaveBeenCalledWith(null, false);
  });

  it('allows requests without an Origin header', () => {
    const callback = validate(undefined);

    expect(callback).toHaveBeenCalledWith(null, true);
  });
});
