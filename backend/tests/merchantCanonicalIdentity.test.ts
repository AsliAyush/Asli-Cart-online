import { describe, it, expect } from 'vitest';
import { extractMerchantCanonicalIdentity } from '../src/utils/merchantCanonicalIdentity.js';
import { AppError } from '../src/utils/appError.js';

describe('Phase 2.5.1 Merchant Canonical Identity Extractor', () => {
  describe('1. Amazon India', () => {
    it('extracts and uppercases ASIN across all supported Amazon URL formats', () => {
      const variants = [
        'https://www.amazon.in/dp/B0CHWRXH8B',
        'https://amazon.in/dp/b0chwrxh8b/',
        'http://www.amazon.in:80/Apple-AirPods-Pro-2nd-Gen/dp/B0CHWRXH8B',
        'https://www.amazon.in/Apple-AirPods-Pro/dp/b0chwrxh8b/ref=sr_1_1?utm_source=google&tag=test-21#customerReviews',
        'https://www.amazon.in/gp/product/b0chwrxh8b?pf_rd_r=XYZ&pd_rd_w=123',
        'https://www.amazon.in/gp/aw/d/B0CHWRXH8B?qid=1700000&sr=8-1',
        'https://www.amazon.in/gp/product/b0chwrxh8b/ref=ox_sc_act_title_1',
      ];

      for (const rawUrl of variants) {
        const result = extractMerchantCanonicalIdentity(rawUrl, 'amazon');
        expect(result.merchantSlug).toBe('amazon');
        expect(result.urlClassification).toBe('PRODUCT_URL');
        expect(result.isConfirmedProductUrl).toBe(true);
        expect(result.strategy).toBe('merchant_identifier');
        expect(result.extractedIdentifier).toBe('B0CHWRXH8B');
        expect(result.canonicalKey).toBe('amazon:asin:B0CHWRXH8B');
        expect(result.canonicalUrl).toBe('https://www.amazon.in/dp/B0CHWRXH8B');
      }
    });

    it('keeps different Amazon ASINs as distinct identities', () => {
      const black128 = extractMerchantCanonicalIdentity(
        'https://www.amazon.in/dp/B0CHX1W1XY',
        'amazon'
      );
      const blue256 = extractMerchantCanonicalIdentity(
        'https://www.amazon.in/dp/B0CHX6N2Z9',
        'amazon'
      );

      expect(black128.canonicalKey).toBe('amazon:asin:B0CHX1W1XY');
      expect(blue256.canonicalKey).toBe('amazon:asin:B0CHX6N2Z9');
      expect(black128.canonicalKey).not.toBe(blue256.canonicalKey);
    });
  });

  describe('2. Flipkart & PID Edge Cases', () => {
    it('normalizes SEO slug variations with identical PID to the same canonicalKey and canonicalUrl', () => {
      const a = extractMerchantCanonicalIdentity(
        'https://www.flipkart.com/apple-iphone-15-blue-128-gb/p/itm123?pid=MOB456&otracker=search&cmpid=1',
        'flipkart'
      );
      const b = extractMerchantCanonicalIdentity(
        'https://dl.flipkart.com/iphone-15/p/itm123/?ppt=browse&pid=MOB456&ppn=hp#specs',
        'flipkart'
      );

      expect(a.urlClassification).toBe('PRODUCT_URL');
      expect(a.isConfirmedProductUrl).toBe(true);
      expect(a.strategy).toBe('merchant_identifier');
      expect(a.canonicalKey).toBe('flipkart:item:itm123:pid:MOB456');
      expect(a.canonicalUrl).toBe('https://www.flipkart.com/p/itm123?pid=MOB456');
      expect(b).toEqual(a);
    });

    it('keeps same item ID with different PIDs, missing PID, and different PID casing distinct conservatively', () => {
      const pidUpper = extractMerchantCanonicalIdentity(
        'https://www.flipkart.com/apple-iphone-15/p/itm123?pid=MOB456&utm_source=google',
        'flipkart'
      );
      const pidLower = extractMerchantCanonicalIdentity(
        'https://www.flipkart.com/apple-iphone-15/p/itm123?pid=mob456',
        'flipkart'
      );
      const pidOther = extractMerchantCanonicalIdentity(
        'https://www.flipkart.com/apple-iphone-15/p/itm123?pid=MOB789',
        'flipkart'
      );
      const noPid = extractMerchantCanonicalIdentity(
        'https://www.flipkart.com/apple-iphone-15/p/itm123',
        'flipkart'
      );

      expect(pidUpper.canonicalKey).toBe('flipkart:item:itm123:pid:MOB456');
      expect(pidLower.canonicalKey).toBe('flipkart:item:itm123:pid:mob456');
      expect(pidOther.canonicalKey).toBe('flipkart:item:itm123:pid:MOB789');
      expect(noPid.canonicalKey).toBe('flipkart:item:itm123');

      expect(
        new Set([
          pidUpper.canonicalKey,
          pidLower.canonicalKey,
          pidOther.canonicalKey,
          noPid.canonicalKey,
        ]).size
      ).toBe(4);
    });

    it('preserves unrelated/variant query parameters alongside PID cleanly in both canonicalUrl and canonicalKey', () => {
      const withVariantParam = extractMerchantCanonicalIdentity(
        'https://www.flipkart.com/iphone/p/itm123?pid=MOB456&storage=256GB&otracker=search',
        'flipkart'
      );
      const pidOnly = extractMerchantCanonicalIdentity(
        'https://www.flipkart.com/iphone/p/itm123?pid=MOB456',
        'flipkart'
      );

      expect(withVariantParam.canonicalUrl).toBe(
        'https://www.flipkart.com/p/itm123?pid=MOB456&storage=256GB'
      );
      expect(withVariantParam.canonicalKey).toMatch(/^flipkart:item:itm123:pid:MOB456:q:[a-f0-9]{16}$/);
      expect(withVariantParam.canonicalKey).not.toBe(pidOnly.canonicalKey);
    });

    it('rejects conflicting duplicate pid parameters on Flipkart URLs', () => {
      expect(() =>
        extractMerchantCanonicalIdentity(
          'https://www.flipkart.com/iphone/p/itm123?pid=MOB456&pid=MOB789',
          'flipkart'
        )
      ).toThrowError(AppError);
    });
  });

  describe('3. Myntra, Ajio, Tata CLiQ, Croma & Canonical URL Consistency', () => {
    it('normalizes Myntra SEO slug variations and /buy consistently for both canonicalKey and canonicalUrl', () => {
      const slugA = extractMerchantCanonicalIdentity(
        'https://www.myntra.com/sports-shoes/puma/running-shoes/12345?utm_medium=cpc',
        'myntra'
      );
      const slugBWithBuy = extractMerchantCanonicalIdentity(
        'https://www.myntra.com/shoes/puma/softride-black/12345/buy#size-chart',
        'myntra'
      );

      expect(slugA.urlClassification).toBe('PRODUCT_URL');
      expect(slugA.isConfirmedProductUrl).toBe(true);
      expect(slugA.canonicalKey).toBe('myntra:style:12345');
      expect(slugA.canonicalUrl).toBe('https://www.myntra.com/12345');
      expect(slugBWithBuy).toEqual(slugA);
    });

    it('extracts Ajio product codes while preserving variant color suffix', () => {
      const black = extractMerchantCanonicalIdentity(
        'https://www.ajio.com/puma-running-shoes/p/469123456_black?utm_campaign=sale',
        'ajio'
      );
      const renamedSlugSameCode = extractMerchantCanonicalIdentity(
        'https://ajio.com/mens-puma-shoes/p/469123456_black',
        'ajio'
      );
      const blue = extractMerchantCanonicalIdentity(
        'https://www.ajio.com/puma-running-shoes/p/469123456_blue',
        'ajio'
      );

      expect(black.canonicalKey).toBe('ajio:item:469123456_black');
      expect(black.canonicalUrl).toBe('https://www.ajio.com/p/469123456_black');
      expect(renamedSlugSameCode).toEqual(black);
      expect(blue.canonicalKey).toBe('ajio:item:469123456_blue');
      expect(blue.canonicalKey).not.toBe(black.canonicalKey);
    });

    it('extracts Tata CLiQ product code from /p-... path segments', () => {
      const a = extractMerchantCanonicalIdentity(
        'https://www.tatacliq.com/lg-55-inch-oled/p-mp123456?srsltid=xyz',
        'tatacliq'
      );
      const b = extractMerchantCanonicalIdentity(
        'https://tatacliq.com/lg-4k-oled-tv/p-mp123456/#reviews',
        'tatacliq'
      );

      expect(a.canonicalKey).toBe('tatacliq:item:mp123456');
      expect(a.canonicalUrl).toBe('https://www.tatacliq.com/p-mp123456');
      expect(b).toEqual(a);
    });

    it('extracts Croma product ID from /p/<id>', () => {
      const a = extractMerchantCanonicalIdentity(
        'https://www.croma.com/sony-wh-1000xm5-wireless/p/262394?utm_source=gs',
        'croma'
      );
      const b = extractMerchantCanonicalIdentity(
        'https://croma.com/sony-audio/p/262394/',
        'croma'
      );

      expect(a.canonicalKey).toBe('croma:item:262394');
      expect(a.canonicalUrl).toBe('https://www.croma.com/p/262394');
      expect(b).toEqual(a);
    });

    it('keeps canonicalKey consistent with canonicalUrl when non-tracking/variant query params exist across merchants', () => {
      const amzBase = extractMerchantCanonicalIdentity(
        'https://www.amazon.in/dp/B0CHWRXH8B?utm_source=google&tag=aff-21',
        'amazon'
      );
      const amzVariantA = extractMerchantCanonicalIdentity(
        'https://www.amazon.in/dp/B0CHWRXH8B?storage=256GB&color=TitaniumGray&gclid=123#techSpecs',
        'amazon'
      );
      const amzVariantB = extractMerchantCanonicalIdentity(
        'https://www.amazon.in/dp/B0CHWRXH8B?color=TitaniumGray&storage=512GB',
        'amazon'
      );

      expect(amzBase.canonicalUrl).toBe('https://www.amazon.in/dp/B0CHWRXH8B');
      expect(amzBase.canonicalKey).toBe('amazon:asin:B0CHWRXH8B');
      expect(amzVariantA.canonicalUrl).toBe(
        'https://www.amazon.in/dp/B0CHWRXH8B?color=TitaniumGray&storage=256GB'
      );
      expect(amzVariantB.canonicalUrl).toBe(
        'https://www.amazon.in/dp/B0CHWRXH8B?color=TitaniumGray&storage=512GB'
      );
      expect(new Set([amzBase.canonicalKey, amzVariantA.canonicalKey, amzVariantB.canonicalKey]).size).toBe(3);

      const myntraSizeM = extractMerchantCanonicalIdentity(
        'https://www.myntra.com/shirts/roadster/casual/998877?size=M&utm_campaign=x',
        'myntra'
      );
      const myntraSizeL = extractMerchantCanonicalIdentity(
        'https://www.myntra.com/shirts/roadster/casual/998877/buy?size=L',
        'myntra'
      );
      expect(myntraSizeM.canonicalKey).not.toBe(myntraSizeL.canonicalKey);
    });
  });

  describe('4. Non-Product Rejection vs Unrecognized Legacy Fallback Classification', () => {
    it('rejects homepages, search pages, category listings, and promotional pages as NON_PRODUCT_URL', () => {
      const nonProductUrls: Array<[string, string]> = [
        ['https://www.amazon.in/', 'amazon'],
        ['https://www.amazon.in/s?k=iphone+15', 'amazon'],
        ['https://www.amazon.in/gp/bestsellers/electronics', 'amazon'],
        ['https://www.amazon.in/goldbox', 'amazon'],
        ['https://www.amazon.in/deals/prime-day', 'amazon'],
        ['https://www.flipkart.com/', 'flipkart'],
        ['https://www.flipkart.com/search?q=headphones', 'flipkart'],
        ['https://www.flipkart.com/mobiles/pr?sid=tyy,4io', 'flipkart'],
        ['https://dl.flipkart.com/s/abcdef123', 'flipkart'],
        ['https://www.myntra.com/category/123', 'myntra'],
        ['https://www.myntra.com/sale/end-of-reason', 'myntra'],
        ['https://www.ajio.com/c/830216001', 'ajio'],
        ['https://www.tatacliq.com/offers', 'tatacliq'],
        ['https://www.croma.com/category/laptops?brand=Apple', 'croma'],
        ['https://www.croma.com/search/caf%C3%A9?q=Blue+Sky', 'croma'],
        ['https://www.croma.com/cart', 'croma'],
      ];

      for (const [url, slug] of nonProductUrls) {
        expect(() => extractMerchantCanonicalIdentity(url, slug)).toThrowError(AppError);
      }
    });

    it('normalizes percent-encoding and produces explicitly marked fallback identity for valid legacy merchant URLs', () => {
      const legacyA = extractMerchantCanonicalIdentity(
        'http://www.croma.com:80/legacy-bundle/Audio-Gear//?brand=Sony&utm_source=promo#top',
        'croma'
      );
      const legacyB = extractMerchantCanonicalIdentity(
        'https://www.croma.com:443/legacy-bundle/Audio-Gear?brand=Sony',
        'croma'
      );

      expect(legacyA.urlClassification).toBe('UNRECOGNIZED_MERCHANT_URL');
      expect(legacyA.isConfirmedProductUrl).toBe(false);
      expect(legacyA.strategy).toBe('fallback_url');
      expect(legacyA.extractedIdentifier).toBeNull();
      expect(legacyA.canonicalUrl).toBe('https://www.croma.com/legacy-bundle/Audio-Gear?brand=Sony');
      expect(legacyA.canonicalKey).toMatch(/^croma:fallback:[a-f0-9]{64}$/);
      expect(legacyB).toEqual(legacyA);

      const percentLower = extractMerchantCanonicalIdentity(
        'https://www.croma.com/legacy/caf%c3%a9?edition=One%2DPlus',
        'croma'
      );
      const percentUpper = extractMerchantCanonicalIdentity(
        'https://www.croma.com/legacy/caf%C3%A9?edition=One-Plus',
        'croma'
      );
      expect(percentLower).toEqual(percentUpper);
    });
  });

  describe('5. Validation, Rejections & Error Handling', () => {
    it('rejects invalid URLs, schemes, Google redirect wrappers, shorteners, and cross-merchant domains', () => {
      const invalidCases: Array<[string, string]> = [
        ['javascript:alert(1)', 'amazon'],
        ['ftp://www.amazon.in/dp/B0CHWRXH8B', 'amazon'],
        ['not-a-valid-url', 'amazon'],
        ['https://www.google.com/shopping/product/12345', 'amazon'],
        ['https://bit.ly/3short', 'amazon'],
        ['https://www.flipkart.com/apple-iphone/p/itm123', 'amazon'],
        ['https://www.amazon.in/dp/B0CHWRXH8B', 'flipkart'],
        ['https://amazon.in.fake-example.com/dp/B0CHWRXH8B', 'amazon'],
        ['https://www.amazon.in/dp/B0CHWRXH8B', 'unknownstore'],
        ['https://www.amazon.in/dp/B0CHWRXH8B', ''],
      ];

      for (const [url, slug] of invalidCases) {
        expect(() => extractMerchantCanonicalIdentity(url, slug)).toThrowError(AppError);
      }
    });

    it('rejects malformed merchant identifiers and malformed percent-encoding instead of fabricating identities', () => {
      const malformedCases: Array<[string, string]> = [
        ['https://www.amazon.in/dp/123', 'amazon'],
        ['https://www.amazon.in/dp/', 'amazon'],
        ['https://www.amazon.in/gp/product/BAD!ASIN', 'amazon'],
        ['https://www.amazon.in/gp/aw/d/SHORT', 'amazon'],
        ['https://www.amazon.in/dp/B0CHWRXH8B/unexpected/extra', 'amazon'],
        ['https://www.amazon.in/gp/product/B0CHWRXH8B/unexpected/extra', 'amazon'],
        ['https://www.flipkart.com/product/p/', 'flipkart'],
        ['https://www.flipkart.com/product/p/ab', 'flipkart'],
        ['https://www.flipkart.com/product/p/itm123?pid=!!!', 'flipkart'],
        ['https://www.myntra.com/shoes/notnumeric/buy', 'myntra'],
        ['https://www.myntra.com/buy', 'myntra'],
        ['https://www.ajio.com/product/p/', 'ajio'],
        ['https://www.tatacliq.com/tv/p-', 'tatacliq'],
        ['https://www.tatacliq.com/tv/p-bad!id', 'tatacliq'],
        ['https://www.croma.com/tv/p/', 'croma'],
        ['https://www.croma.com/tv/p/789%ZZ', 'croma'],
        ['https://www.amazon.in/dp/B0CHWRXH8B?q=%E0%A4%A', 'amazon'],
      ];

      for (const [url, slug] of malformedCases) {
        expect(() => extractMerchantCanonicalIdentity(url, slug)).toThrowError(AppError);
      }
    });
  });
});
