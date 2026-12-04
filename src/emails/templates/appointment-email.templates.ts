type TemplateInput = {
  businessName: string;
  serviceName: string;
  appointmentLocalStart: string;
  appointmentLocalEnd: string;
  clientName: string;
  link?: string;
};

type EmailTemplateResult = {
  subject: string;
  html: string;
  text: string;
};

export type AppointmentEmailTemplate =
  | 'appointment-created-client'
  | 'appointment-created-business'
  | 'appointment-confirmed-client'
  | 'appointment-cancelled-client'
  | 'appointment-cancelled-business'
  | 'appointment-rescheduled-client'
  | 'appointment-rescheduled-business'
  | 'appointment-on-the-way-client'
  | 'appointment-arrived-client'
  | 'appointment-completed-client'
  | 'appointment-review-request-client'
  | 'appointment-reminder-24h'
  | 'appointment-reminder-2h';

type Copy = { subject: string; title: string; message: string };

export function appointmentCopy(
  template: AppointmentEmailTemplate,
  input: Pick<TemplateInput, 'businessName' | 'serviceName' | 'clientName'>,
): Copy {
  const hello = `Olá, ${input.clientName}.`;
  const copies: Record<AppointmentEmailTemplate, Copy> = {
    'appointment-created-client': {
      subject: `Pedido de horário enviado para ${input.businessName}`,
      title: 'Seu horário foi reservado',
      message: `${hello} Falta o profissional confirmar. Avisamos por aqui.`,
    },
    'appointment-created-business': {
      subject: `Novo agendamento de ${input.clientName}`,
      title: 'Você recebeu um agendamento',
      message: 'Abra o Sloty para confirmar o horário.',
    },
    'appointment-confirmed-client': {
      subject: `${input.businessName} confirmou seu horário`,
      title: 'Horário confirmado',
      message: `${hello} Está tudo certo para o atendimento.`,
    },
    'appointment-cancelled-client': {
      subject: `Agendamento em ${input.businessName} cancelado`,
      title: 'Agendamento cancelado',
      message: `${hello} Este horário não está mais reservado.`,
    },
    'appointment-cancelled-business': {
      subject: `${input.clientName} teve um agendamento cancelado`,
      title: 'Agendamento cancelado',
      message: 'O horário voltou a ficar livre na sua agenda.',
    },
    'appointment-rescheduled-client': {
      subject: `Novo horário em ${input.businessName}`,
      title: 'Agendamento remarcado',
      message: `${hello} Confira o novo dia e horário.`,
    },
    'appointment-rescheduled-business': {
      subject: `${input.clientName} tem um novo horário`,
      title: 'Agendamento remarcado',
      message: 'Confira o novo horário e confirme no Sloty se precisar.',
    },
    'appointment-on-the-way-client': {
      subject: `${input.businessName} está a caminho`,
      title: 'O profissional está a caminho',
      message: `${hello} ${input.businessName} saiu para o seu atendimento.`,
    },
    'appointment-arrived-client': {
      subject: `${input.businessName} chegou`,
      title: 'O profissional chegou',
      message: `${hello} ${input.businessName} informou que já chegou.`,
    },
    'appointment-completed-client': {
      subject: `Como foi o atendimento com ${input.businessName}?`,
      title: 'Atendimento concluído',
      message: `${hello} Conte como foi: sua avaliação ajuda outras pessoas.`,
    },
    'appointment-review-request-client': {
      subject: `${input.businessName} gostaria da sua avaliação`,
      title: 'Falta a sua avaliação',
      message: `${hello} Leva menos de um minuto avaliar o atendimento.`,
    },
    'appointment-reminder-24h': {
      subject: `Lembrete: ${input.serviceName} é amanhã`,
      title: 'Seu atendimento é amanhã',
      message: `${hello} Se não puder ir, remarque pelo Sloty com antecedência.`,
    },
    'appointment-reminder-2h': {
      subject: `Lembrete: ${input.serviceName} em 2 horas`,
      title: 'Falta pouco',
      message: `${hello} Seu atendimento começa em cerca de 2 horas.`,
    },
  };

  return copies[template];
}

/** Nomes são digitados por usuários, então nunca entram no HTML sem escape. */
function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ] as string,
  );
}

export function renderAppointmentEmailTemplate(
  template: AppointmentEmailTemplate,
  input: TemplateInput,
): EmailTemplateResult {
  const copy = appointmentCopy(template, input);
  const rows: Array<[string, string]> = [
    ['Serviço', input.serviceName],
    ['Profissional', input.businessName],
    ['Cliente', input.clientName],
    ['Início', input.appointmentLocalStart],
    ['Fim', input.appointmentLocalEnd],
  ];

  const table = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:6px 0;color:#505A75;font-size:13px">${label}</td><td style="padding:6px 0;text-align:right;font-weight:600;font-size:14px">${escapeHtml(value)}</td></tr>`,
    )
    .join('');
  const button = input.link
    ? `<p style="text-align:center;margin:24px 0 0"><a href="${escapeHtml(input.link)}" style="display:inline-block;background:#5B3AD6;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 24px;border-radius:12px">Abrir no Sloty</a></p>`
    : '';

  return {
    subject: copy.subject,
    html: `<div style="background:#F6F6FC;padding:24px 12px;font-family:Arial,sans-serif;color:#1E2845"><div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #E4E4F0;border-radius:16px;padding:24px"><p style="margin:0 0 16px;font-weight:800;letter-spacing:3px;color:#5B3AD6">SLOTY</p><h1 style="margin:0 0 8px;font-size:20px">${escapeHtml(copy.title)}</h1><p style="margin:0 0 16px;font-size:14px;line-height:21px;color:#505A75">${escapeHtml(copy.message)}</p><table style="width:100%;border-collapse:collapse;border-top:1px solid #E4E4F0">${table}</table>${button}</div><p style="text-align:center;font-size:12px;color:#656E89">Serviços e agendamentos inteligentes</p></div>`,
    text: [
      copy.title,
      copy.message,
      '',
      ...rows.map(([label, value]) => `${label}: ${value}`),
      ...(input.link ? ['', input.link] : []),
    ].join('\n'),
  };
}
