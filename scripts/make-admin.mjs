// Dá (ou tira) o papel de administrador, que pode analisar denúncias:
//   npm run admin:grant -- email@exemplo.com
//   npm run admin:grant -- email@exemplo.com remove
// Use uma conta própria, separada da conta de prestador ou de cliente.
import { PrismaClient } from '@prisma/client';

const [email, mode] = process.argv.slice(2);
if (!email) {
  console.error('Uso: npm run admin:grant -- <email> [remove]');
  process.exit(1);
}

const prisma = new PrismaClient();
const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
if (!user) {
  console.error('Nenhuma conta com esse e-mail.');
  process.exit(1);
}

const hasBusiness = await prisma.business.count({ where: { ownerId: user.id } });
const role = mode === 'remove' ? (hasBusiness ? 'OWNER' : 'CLIENT') : 'ADMIN';
await prisma.user.update({ where: { id: user.id }, data: { role } });
console.log(`${user.email}: ${role}`);
await prisma.$disconnect();
