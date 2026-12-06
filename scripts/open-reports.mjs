// Lista as denúncias em aberto, da mais antiga para a mais nova:
//   npm run reports:open
// Para decidir, use PATCH /v1/admin/reports/:id com uma conta administradora.
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const reports = await prisma.report.findMany({
  where: { status: 'OPEN' },
  orderBy: { createdAt: 'asc' },
  include: {
    reporter: { select: { name: true, email: true } },
    targetUser: { select: { name: true, email: true } },
  },
});

if (reports.length === 0) {
  console.log('Nenhuma denúncia em aberto.');
}
for (const report of reports) {
  console.log(
    [
      `\n#${report.id}  ${report.createdAt.toLocaleString('pt-BR')}`,
      `  ${report.targetType} ${report.targetId}  motivo: ${report.reason}`,
      `  denunciado: ${report.targetUser?.name ?? '-'} (${report.targetUser?.email ?? '-'})`,
      `  por: ${report.reporter.name} (${report.reporter.email})`,
      report.details ? `  detalhes: ${report.details}` : '',
      `  conteúdo: ${JSON.stringify(report.snapshot)}`,
    ]
      .filter(Boolean)
      .join('\n'),
  );
}
await prisma.$disconnect();
