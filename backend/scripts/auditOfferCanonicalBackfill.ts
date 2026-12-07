import fs from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import {
  createPrismaReadOnlyOfferBatchFetcher,
  formatCanonicalAuditCsvReports,
  formatCanonicalAuditJsonReport,
  runCanonicalBackfillDryRunAudit,
} from '../src/utils/canonicalBackfillAudit.js';

/**
 * CLI entrypoint for strictly read-only Offer canonical identity dry-run audit.
 * Safety guard: refuses non-dry-run flags and never executes database writes or deletes.
 */
async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--apply') || args.includes('--write') || args.includes('--fix')) {
    console.error('Refusing execution: Phase 2.5.5 audit script supports --dry-run (read-only) mode only.');
    process.exit(1);
  }

  const includeCanonicalColumns = args.includes('--with-canonical-columns');
  const outDirArg = args.find((a) => a.startsWith('--out-dir='));
  const outputDir = outDirArg ? path.resolve(outDirArg.split('=')[1]) : null;

  const prisma = new PrismaClient();
  try {
    const fetchBatch = createPrismaReadOnlyOfferBatchFetcher(prisma, {
      includeCanonicalColumns,
    });
    const report = await runCanonicalBackfillDryRunAudit({ fetchBatch, batchSize: 200 });
    const jsonOutput = formatCanonicalAuditJsonReport(report);
    const csvOutputs = formatCanonicalAuditCsvReports(report);

    if (outputDir) {
      fs.mkdirSync(outputDir, { recursive: true });
      fs.writeFileSync(path.join(outputDir, 'canonical-audit-report.json'), jsonOutput, 'utf8');
      fs.writeFileSync(
        path.join(outputDir, 'canonical-audit-duplicates.csv'),
        csvOutputs.duplicateGroupsCsv,
        'utf8'
      );
      fs.writeFileSync(
        path.join(outputDir, 'canonical-audit-exceptions.csv'),
        csvOutputs.exceptionsCsv,
        'utf8'
      );
      fs.writeFileSync(
        path.join(outputDir, 'canonical-audit-variants.csv'),
        csvOutputs.variantsCsv,
        'utf8'
      );
      console.log(`Dry-run canonical audit reports written to ${outputDir}`);
    } else {
      console.log(JSON.stringify({ mode: report.mode, totals: report.totals }, null, 2));
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Canonical backfill dry-run audit failed:', err?.message || err);
  process.exit(1);
});
