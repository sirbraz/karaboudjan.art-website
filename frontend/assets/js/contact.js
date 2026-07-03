const inputs = document.querySelectorAll('.input');
const sendButton = document.getElementById('sendButton');
const checkbox = document.getElementById('termsCheckbox');

// Função para habilitar ou desabilitar o botão de envio com base no checkbox
function toggleSubmitButton() {
  sendButton.disabled = !checkbox.checked;
}

// Adiciona os listeners para foco e validação nos campos de entrada
const handleFocus = ({ target }) => {
  const span = target.previousElementSibling;
  span.classList.add('span-active');
};

const handleFocusOut = ({ target }) => {
  if (target.value === '') {
    const span = target.previousElementSibling;
    span.classList.remove('span-active');
  }
};

const handleChange = () => {
  const [name, topic, email, message] = inputs;

  if (
    name.value &&
    topic.value.length &&
    email.value.length &&
    message.value.length >= 8 &&
    checkbox.checked
  ) {
    sendButton.removeAttribute('disabled');
  } else {
    sendButton.setAttribute('disabled', '');
  }
};

// Adiciona listeners para focar e desfocar dos inputs
inputs.forEach((input) => input.addEventListener('focus', handleFocus));
inputs.forEach((input) => input.addEventListener('focusout', handleFocusOut));
inputs.forEach((input) => input.addEventListener('input', handleChange));
checkbox.addEventListener('change', handleChange);

// Função para exibir o pop-up de confirmação ao enviar o formulário
function showConfirmationPopup(event) {
  event.preventDefault(); // Previne o envio imediato do formulário
  const popup = document.getElementById("confirmationPopup");
  popup.classList.add("active");

  // Fecha o pop-up e envia o formulário após 2 segundos
  setTimeout(() => {
    popup.classList.remove("active");
    document.forms[0].submit(); // Envia o formulário real após o pop-up
  }, 2000);
}

// Função para fechar o pop-up de confirmação (opcional)
function closeConfirmationPopup() {
  const popup = document.getElementById("confirmationPopup");
  popup.classList.remove("active");
}

// Associa o envio do formulário à função de exibição do pop-up
document.forms[0].addEventListener('submit', showConfirmationPopup);

// Chama toggleSubmitButton ao alterar o estado do checkbox
checkbox.addEventListener('change', toggleSubmitButton);
