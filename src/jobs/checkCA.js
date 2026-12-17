const fs = require('fs');
const path = require('path');
require('dotenv').config({ quiet: true, path: path.join(__dirname, '..', '..', '.env') });
const { CustomLog } = require('./../utils/logger');
const { parentPort } = require('worker_threads');
const { JuricaOracle } = require('../jurica-oracle');
const { MongoClient } = require('mongodb');
const { DateTime } = require('luxon');
const ms = require('ms');

let selfKill = setTimeout(cancel, ms('30m'));

function end() {
  clearTimeout(selfKill);
  if (parentPort) parentPort.postMessage('done');
  kill(0);
}

function cancel() {
  clearTimeout(selfKill);
  if (parentPort) parentPort.postMessage('cancelled');
  kill(1);
}

function kill(code) {
  process.exit(code);
}

async function main() {
  console.log(`OpenJustice - Start checking CA updates:`, new Date().toLocaleString());
  try {
    await checkJuricaUpdates();
  } catch (e) {
    console.error('checkJuricaUpdates error', e);
  }
  console.log('OpenJustice - End checking CA updates:', new Date().toLocaleString());
  setTimeout(end, ms('1s'));
}

async function checkJuricaUpdates() {
  const diff = [
    'JDEC_HTML_SOURCE',
    'JDEC_DATE',
    'JDEC_DATE_MAJ',
    'JDEC_ID_JURIDICTION',
    'JDEC_CODE_JURIDICTION',
    'JDEC_JURIDICTION',
    'JDEC_CODE_AUTORITE',
    'JDEC_LIB_AUTORITE',
    'JDEC_NUM_RG',
    'JDEC_NUM_REGISTRE',
    'JDEC_NOTICE_FORMAT',
    'JDEC_LIBELLE',
    'JDEC_COMPOSITION',
    'JDEC_SOMMAIRE',
    'IND_ANO',
    'AUT_ANO',
    'JDEC_SELECTION',
    'JDEC_MATIERE_DETERMINEE',
    'JDEC_POURVOI_LOCAL',
    'JDEC_POURVOI_CCASS',
    'JDEC_COLL_DECS_ATTQ',
    'JDEC_FIC_ARCHIVE',
    'JDEC_NOTA_ADMIN',
    'DT_ENVOI_ABONNES',
    'JDEC_LIBNAC',
    'JDEC_CODNACPART',
    'JDEC_LIBNACPART',
    '_portalis',
    'JDEC_CODE',
    'JDEC_CODNAC',
    'JDEC_IND_DEC_PUB',
    'IND_PM',
    'IND_ADRESSE',
    'IND_DT_NAISSANCE',
    'IND_DT_DECE',
    'IND_DT_MARIAGE',
    'IND_IMMATRICULATION',
    'IND_CADASTRE',
    'IND_CHAINE',
    'IND_COORDONNEE_ELECTRONIQUE',
    'IND_PRENOM_PROFESSIONEL',
    'IND_NOM_PROFESSIONEL',
    'JDEC_OCC_COMP',
    'JDEC_OCC_COMP_LIBRE',
    'JDEC_COLL_PARTIES',
    '_bloc_occultation',
  ];
  const reprocess = [
    'JDEC_CODNACPART',
    'JDEC_CODE',
    'JDEC_CODNAC',
    'JDEC_IND_DEC_PUB',
    'IND_PM',
    'IND_ADRESSE',
    'IND_DT_NAISSANCE',
    'IND_DT_DECE',
    'IND_DT_MARIAGE',
    'IND_IMMATRICULATION',
    'IND_CADASTRE',
    'IND_CHAINE',
    'IND_COORDONNEE_ELECTRONIQUE',
    'IND_PRENOM_PROFESSIONEL',
    'IND_NOM_PROFESSIONEL',
    'JDEC_OCC_COMP',
    'JDEC_HTML_SOURCE',
    'JDEC_OCC_COMP_LIBRE',
    '_bloc_occultation',
    'JDEC_SOMMAIRE',
    'JDEC_SELECTION',
  ];
  const sensitive = ['JDEC_HTML_SOURCE', 'JDEC_COLL_PARTIES', 'JDEC_OCC_COMP_LIBRE', 'JDEC_SOMMAIRE'];
  const doNotCount = ['IND_ANO', 'AUT_ANO', 'DT_ANO', 'DT_MODIF_ANO', 'DT_ENVOI_ABONNES'];
  const client = new MongoClient(process.env.MONGO_URI, { directConnection: true });
  await client.connect();
  const database = client.db(process.env.MONGO_DBNAME);
  const rawJurica = database.collection(process.env.MONGO_JURICA_COLLECTION);
  const juricaSource = new JuricaOracle();
  await juricaSource.connect();
  let skipCount = 0;
  let errorCount = 0;
  let updateCount = 0;
  let criticalUpdateCount = 0;
  let now = DateTime.now();
  let juricaLastDate;
  try {
    juricaLastDate = DateTime.fromISO(
      fs.readFileSync(path.join(__dirname, 'data', 'checkJuricaUpdates.lastDate')).toString(),
    );
  } catch (ignore) {
    juricaLastDate = now.minus({ days: 2 });
  }
  const juricaResult = await juricaSource.getModifiedSince(juricaLastDate.toJSDate());
  for (let i = 0; i < juricaResult.length; i++) {
    let row = juricaResult[i];
    let diffCount = 0;
    let updated = false;
    let reprocessUpdated = false;
    let raw = await rawJurica.findOne({ _id: row._id });
    try {
      if (raw !== null) {
        const changelog = {};
        diff.forEach((key) => {
          if (JSON.stringify(row[key]) !== JSON.stringify(raw[key])) {
            if (doNotCount.indexOf(key) === -1) {
              diffCount++;
            }
            updated = true;
            if (sensitive.indexOf(key) !== -1) {
              changelog[key] = {
                old: '[SENSITIVE]',
                new: '[SENSITIVE]',
              };
            } else {
              changelog[key] = {
                old: JSON.stringify(raw[key]),
                new: JSON.stringify(row[key]),
              };
            }
            if (reprocess.indexOf(key) !== -1) {
              reprocessUpdated = true;
            }
          }
        });

        if (updated === true && diffCount > 0) {
          updateCount++;
          if (reprocessUpdated === true) {
            criticalUpdateCount++;
            CustomLog.info({
              operations: ['other', 'checkJuricaUpdates'],
              path: 'src/jobs/checkCA.js',
              message: `Critical CA update (${row._id}) - Diff: ${JSON.stringify(changelog)}`,
              decision: {
                sourceId: row._id,
                sourceName: 'jurica',
              },
            });
          } else {
            CustomLog.info({
              operations: ['other', 'checkJuricaUpdates'],
              path: 'src/jobs/checkCA.js',
              message: `Relevant CA update (${row._id}) - Diff: ${JSON.stringify(changelog)}`,
              decision: {
                sourceId: row._id,
                sourceName: 'jurica',
              },
            });
          }
        } else {
          skipCount++;
          CustomLog.warn({
            operations: ['other', 'checkJuricaUpdates'],
            path: 'src/jobs/checkCA.js',
            message: `Irrelevant CA update (${row._id}) - Diff: ${JSON.stringify(changelog)}`,
            decision: {
              sourceId: row._id,
              sourceName: 'jurica',
            },
          });
        }
      } else {
        errorCount++;
        CustomLog.warn({
          operations: ['other', 'checkJuricaUpdates'],
          path: 'src/jobs/checkCA.js',
          message: `Non-existing CA update (${row._id})`,
          decision: {
            sourceId: row._id,
            sourceName: 'jurica',
          },
        });
      }
    } catch (e) {
      errorCount++;
      CustomLog.warn({
        operations: ['other', 'checkJuricaUpdates'],
        path: 'src/jobs/checkCA.js',
        message: `Error checking CA update (${row._id}) - Error: ${e}`,
        decision: {
          sourceId: row._id,
          sourceName: 'jurica',
        },
      });
    }

    // Update last date marker
    let modifTime = DateTime.fromISO(row.JDEC_DATE_MAJ);
    juricaLastDate = DateTime.max(juricaLastDate, modifTime);
  }

  // Store last date marker
  try {
    fs.writeFileSync(path.join(__dirname, 'data', 'checkJuricaUpdates.lastDate'), juricaLastDate.toISO());
  } catch (ignore) {}

  await client.close();
  await juricaSource.close();
  CustomLog.info({
    operations: ['other', 'checkJuricaUpdates'],
    path: 'src/jobs/checkCA.js',
    message: `Done checking CA updates - Updates: ${updateCount} (critical: ${criticalUpdateCount}), Errors: ${errorCount}, Skip: ${skipCount}.`,
  });
  return true;
}

main();
