'use strict';

function cleanText(value, maxLength = 120) {
    return String(value ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, maxLength);
}

function cleanGeoHeader(value, maxLength = 100) {
    const raw = Array.isArray(value) ? value[0] : value;
    let decoded = String(raw ?? '');
    try { decoded = decodeURIComponent(decoded); } catch { /* retain the original header */ }
    return cleanText(decoded.replace(/\+/g, ' '), maxLength).replace(/\s+/g, ' ');
}

function countryNameInArabic(countryCode) {
    if (!/^[A-Z]{2}$/.test(countryCode)) return '';
    try {
        return new Intl.DisplayNames(['ar'], { type: 'region' }).of(countryCode) || countryCode;
    } catch {
        return countryCode;
    }
}

function approximateLocationFromHeaders(headers = {}) {
    const city = cleanGeoHeader(headers['x-vercel-ip-city'], 100);
    const region = cleanGeoHeader(headers['x-vercel-ip-country-region'], 80);
    const countryCode = cleanGeoHeader(headers['x-vercel-ip-country'], 2).toUpperCase();
    const countryName = countryNameInArabic(countryCode);
    const timeZone = cleanGeoHeader(headers['x-vercel-ip-timezone'], 60);
    const label = [city, region, countryName].filter(Boolean).join('، ');
    if (!label) return { source: 'unavailable', label: 'غير متاح' };
    return {
        source: 'ip',
        label,
        city,
        region,
        countryCode,
        countryName,
        timeZone
    };
}

function validatedGpsLocation(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (value.latitude == null || value.longitude == null || value.accuracyMeters == null) return null;
    const latitude = Number(value.latitude);
    const longitude = Number(value.longitude);
    const accuracyMeters = Number(value.accuracyMeters);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
        !Number.isFinite(accuracyMeters) || accuracyMeters < 0 || accuracyMeters > 100000) {
        return null;
    }
    return {
        source: 'gps',
        latitude: Math.round(latitude * 100000) / 100000,
        longitude: Math.round(longitude * 100000) / 100000,
        accuracyMeters: Math.round(accuracyMeters),
        label: 'إحداثيات موقع الجهاز'
    };
}

module.exports = { approximateLocationFromHeaders, validatedGpsLocation };
