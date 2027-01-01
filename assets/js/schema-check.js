/* ===========================================================
 * SERPSCOPE — Structured data: what's there, what's broken, and
 * what's missing before Google can use it for a rich result.
 * =========================================================== */

(function (global) {
  'use strict';
  const SS = global.SERPSCOPE || (global.SERPSCOPE = {});

  // Properties Google requires for a rich result. "a|b" means at least one.
  // Types with nothing required, such as Article or Organization, aren't here.
  const REQUIRED = {
    Product: ['name', 'offers|review|aggregateRating'],
    Recipe: ['name', 'image'],
    Event: ['name', 'startDate', 'location'],
    LocalBusiness: ['name', 'address'],
    VideoObject: ['name', 'thumbnailUrl', 'uploadDate'],
    JobPosting: ['title', 'description', 'datePosted', 'hiringOrganization', 'jobLocation|jobLocationType'],
    BreadcrumbList: ['itemListElement'],
  };
  const LOCAL_BUSINESS = /^(AccountingService|Attorney|AutoDealer|AutoRepair|AutomotiveBusiness|Bakery|BarOrPub|BeautySalon|CafeOrCoffeeShop|ChildCare|DaySpa|Dentist|Electrician|EmergencyService|EntertainmentBusiness|ExerciseGym|FinancialService|Florist|FoodEstablishment|FurnitureStore|GeneralContractor|HVACBusiness|HairSalon|HealthAndBeautyBusiness|HealthClub|HomeAndConstructionBusiness|Hotel|HousePainter|InsuranceAgency|JewelryStore|LegalService|LocalBusiness|Locksmith|LodgingBusiness|MedicalBusiness|MedicalClinic|MovingCompany|NailSalon|Notary|Optician|Pharmacy|Physician|Plumber|ProfessionalService|RealEstateAgent|Restaurant|RoofingContractor|SelfStorage|SportsActivityLocation|Store|TravelAgency|VeterinaryCare)$/;

  const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const typesOf = (node) => list(node['@type']).map((t) => String(t).replace(/^https?:\/\/schema\.org\//i, ''));
  const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);

  // Some templates wrap JSON-LD in an HTML comment or CDATA. That's harmless.
  const unwrap = (text) => text.trim().replace(/^(\/\/\s*|\/\*\s*)?(<!--|<!\[CDATA\[)(\s*\*\/)?/, '').replace(/(\/\/\s*|\/\*\s*)?(-->|\]\]>)(\s*\*\/)?$/, '');

  // The text around the mistake, if the browser says where it is.
  function near(text, message) {
    const at = parseInt((message.match(/position (\d+)/) || [])[1], 10);
    if (!(at >= 0)) return '';
    const from = Math.max(0, at - 40);
    return (from ? '…' : '') + text.slice(from, at + 20).replace(/\s+/g, ' ').trim() + (at + 20 < text.length ? '…' : '');
  }

  function missingFrom(node) {
    return typesOf(node).flatMap((type) => {
      const kind = REQUIRED[type] ? type : LOCAL_BUSINESS.test(type) ? 'LocalBusiness' : /Event$/.test(type) ? 'Event' : null;
      const missing = (REQUIRED[kind] || []).filter((need) => need.split('|').every((p) => isEmpty(node[p])));
      return missing.length ? [{ type, name: typeof node.name === 'string' ? node.name : '', missing: missing.map((m) => m.split('|').join(' or ')) }] : [];
    });
  }

  function read(doc) {
    const errors = [], incomplete = [], types = new Set(), nodes = [];
    let blocks = 0;
    const visit = (value, top) => {
      if (Array.isArray(value)) return value.forEach((v) => visit(v, top));
      if (!value || typeof value !== 'object') return;
      nodes.push(value);
      typesOf(value).forEach((t) => types.add(t));
      // Nested items often just name something, so only whole items are judged.
      if (top) incomplete.push(...missingFrom(value));
      Object.entries(value).forEach(([key, v]) => visit(v, top && key === '@graph'));
    };
    doc.querySelectorAll('script[type*="ld+json" i]').forEach((el) => {
      const text = unwrap(el.textContent);
      try { visit(JSON.parse(text), true); blocks++; } catch (e) { errors.push({ message: text ? e.message : 'the block is empty', near: near(text, e.message) }); }
    });
    doc.querySelectorAll('[itemscope][itemtype]').forEach((el) => {
      el.getAttribute('itemtype').split(/\s+/).forEach((t) => { const m = t.match(/schema\.org\/(\w+)/i); if (m) types.add(m[1]); });
    });
    // The first value any item gives for a property, e.g. dateModified.
    const first = (key) => { const node = nodes.find((n) => !isEmpty(n[key])); return node ? node[key] : null; };
    return { blocks, errors, incomplete, types: [...types], first };
  }

  SS.schemaCheck = { read };
})(window);
