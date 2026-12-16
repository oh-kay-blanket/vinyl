const fs = require('fs');
const path = require('path');
const https = require('https');
require('dotenv').config();

const TOKEN = process.env.DISCOGS_TOKEN;
const USERNAME = 'oh-kay';
const PER_PAGE = 100;
const OUTPUT = path.join(__dirname, '..', 'src', 'records.json');

if (!TOKEN) {
  console.error('Missing DISCOGS_TOKEN in .env');
  process.exit(1);
}

function fetchPage(page) {
  return new Promise((resolve, reject) => {
    const url = `https://api.discogs.com/users/${USERNAME}/collection/folders/0/releases?page=${page}&per_page=${PER_PAGE}&sort=added&sort_order=desc&token=${TOKEN}`;
    https.get(url, { headers: { 'User-Agent': 'VinylApp/1.0' } }, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode}: ${body}`));
          return;
        }
        resolve(JSON.parse(body));
      });
    }).on('error', reject);
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripDisambiguation(name) {
  return name.replace(/\s*\(\d+\)$/, '');
}

function extractSpeed(descriptions) {
  if (!descriptions) return '';
  for (const d of descriptions) {
    if (d.includes('45 RPM')) return '45';
    if (d.includes('33 RPM')) return '33';
  }
  return '';
}

function fetchMaster(masterId) {
  return new Promise((resolve) => {
    const url = `https://api.discogs.com/masters/${masterId}?token=${TOKEN}`;
    https.get(url, { headers: { 'User-Agent': 'VinylApp/1.0' } }, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve(null);
          return;
        }
        resolve(JSON.parse(body));
      });
    }).on('error', () => resolve(null));
  });
}

function transformRelease(release, originalYear) {
  const info = release.basic_information;
  const format = info.formats && info.formats[0];
  const genres = [...(info.genres || []), ...(info.styles || [])];

  return {
    id: String(info.id),
    artist: stripDisambiguation(info.artists[0].name),
    album: info.title,
    genre: genres.join(', '),
    year: String(info.year),
    original_year: originalYear && originalYear !== String(info.year) ? originalYear : '',
    discs: format ? format.qty : '',
    speed: format ? extractSpeed(format.descriptions) : '',
    bought: release.date_added ? release.date_added.substring(0, 4) : '',
    date_added: release.date_added || '',
    thumb: info.thumb || '',
    cover_image: info.cover_image || '',
  };
}

function loadExistingRecords() {
  if (!fs.existsSync(OUTPUT)) {
    return [];
  }
  return JSON.parse(fs.readFileSync(OUTPUT, 'utf-8'));
}

async function main() {
  const existingRecords = loadExistingRecords();
  const existingIds = new Set(existingRecords.map((r) => String(r.id)));
  console.log(`Loaded ${existingRecords.length} existing records from ${OUTPUT}`);
  console.log('Checking Discogs for new additions...');

  const newReleases = [];
  let page = 1;
  let totalPages = 1;

  while (page <= totalPages) {
    if (page > 1) {
      await delay(1000);
    }

    const data = await fetchPage(page);
    totalPages = data.pagination.pages;

    let hitExisting = false;
    for (const release of data.releases) {
      const id = String(release.basic_information.id);
      if (existingIds.has(id)) {
        hitExisting = true;
      } else {
        newReleases.push(release);
      }
    }

    console.log(`Page ${page}/${totalPages}: ${newReleases.length} new record(s) found so far`);

    if (hitExisting) {
      break;
    }

    page++;
  }

  if (newReleases.length === 0) {
    console.log('Already up to date! No new records to add.');
    return;
  }

  console.log(`Fetching master releases for ${newReleases.length} new record(s)...`);

  const masterCache = {};
  const newRecords = [];

  for (let i = 0; i < newReleases.length; i++) {
    const release = newReleases[i];
    const masterId = release.basic_information.master_id;
    let originalYear = '';

    if (masterId && masterId !== 0) {
      if (masterCache[masterId] !== undefined) {
        originalYear = masterCache[masterId];
      } else {
        await delay(1000);
        const master = await fetchMaster(masterId);
        originalYear = master && master.year ? String(master.year) : '';
        masterCache[masterId] = originalYear;
        console.log(`Master ${Object.keys(masterCache).length}: ${release.basic_information.title} (${originalYear || 'unknown'})`);
      }
    }

    newRecords.push(transformRelease(release, originalYear));
  }

  const updatedRecords = [...existingRecords, ...newRecords];
  fs.writeFileSync(OUTPUT, JSON.stringify(updatedRecords, null, 2) + '\n');
  console.log(`Added ${newRecords.length} new record(s) (${updatedRecords.length} total) to ${OUTPUT}`);
}

main().catch((err) => {
  console.error('Sync failed:', err.message);
  process.exit(1);
});
