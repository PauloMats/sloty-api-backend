// Dá o plano Pro por um tempo (teste ou cortesia de fundador):
//   npm run plan:grant -- email@exemplo.com 3
// Com 0 meses, volta para o Grátis.
import { PrismaClient } from '@prisma/client';

const [email, months = '1'] = process.argv.slice(2);
const amount = Number(months);

if (!email || !Number.isInteger(amount) || amount < 0) {
  console.error('Uso: npm run plan:grant -- <email do prestador> <meses>');
  process.exit(1);
}

const prisma = new PrismaClient();
const business = await prisma.business.findFirst({
  where: { owner: { email: email.toLowerCase() } },
  orderBy: { createdAt: 'asc' },
});

if (!business) {
  console.error('Nenhum negócio para esse e-mail.');
  process.exit(1);
}

const proUntil = amount === 0 ? null : new Date();
proUntil?.setMonth(proUntil.getMonth() + amount);
await prisma.business.update({
  where: { id: business.id },
  data: { proUntil },
});
console.log(
  proUntil
    ? `${business.name}: Pro até ${proUntil.toLocaleDateString('pt-BR')}`
    : `${business.name}: Grátis`,
);
await prisma.$disconnect();
