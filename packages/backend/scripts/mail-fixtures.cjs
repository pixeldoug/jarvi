'use strict';
// Synthetic subjects, bodies and canned suggestions shared by both test modes.
const messages = {
  gmail: [
    ['Contrato do projeto Lótus', 'Por favor, revise o contrato até amanhã. Prepare também a ata da reunião.', [
      ['Revisar o contrato do projeto Lótus', 'Review the Lotus contract', '2032-03-18'],
      ['Preparar a ata da reunião', 'Prepare meeting minutes', null],
    ]],
    ['Apresentação de março', 'Atualize os slides até 22 de março de 2032.', [
      ['Atualizar os slides', 'Update the slides', '2032-03-22'],
    ]],
    ['Boletim da equipe', 'A apresentação foi aprovada. Apenas para ciência.', []],
  ],
  outlook: [
    ['Orçamento da feira', 'Confirme o orçamento até amanhã. Solicite também o mapa do evento.', [
      ['Confirmar o orçamento da feira', 'Confirm the fair budget', '2032-03-18'],
      ['Solicitar o mapa do evento', 'Request the event map', null],
    ]],
    ['Entrega da maquete', 'Entregue a maquete até 24 de março de 2032.', [
      ['Entregar a maquete', 'Deliver the model', '2032-03-24'],
    ]],
    ['Reserva confirmada', 'A sala já está reservada. Nenhuma ação necessária.', []],
  ],
};
module.exports = messages;
