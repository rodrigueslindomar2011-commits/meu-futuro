(function () {
  "use strict";

  const status = document.getElementById("privacy-rights-status");
  const exportButton = document.getElementById("privacy-export");
  const deleteForm = document.getElementById("privacy-delete-form");
  const profileForm = document.getElementById("privacy-profile-form");
  const profileStatus = document.getElementById("privacy-profile-status");

  if (!status || !exportButton || !deleteForm) return;

  async function responseBody(response) {
    try {
      return await response.json();
    } catch (error) {
      throw new Error("O servidor retornou uma resposta inválida.");
    }
  }

  if (profileForm && profileStatus) {
    function setProfileField(name, value) {
      profileForm.elements.namedItem(name).value = value;
    }

    async function loadProfile() {
      const accountId = window.meuFuturoStorage.getCurrentAccountId();
      if (!accountId) {
        profileStatus.textContent = "Entre na sua conta para carregar e corrigir seus dados.";
        return;
      }

      try {
        const response = await fetch(
          "/api/aluno/" + encodeURIComponent(accountId),
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: { Accept: "application/json" }
          }
        );
        const body = await responseBody(response);
        if (!response.ok) {
          throw new Error(body.erro || "Não foi possível carregar os dados do perfil.");
        }
        const aluno = body.aluno;
        setProfileField("nome", aluno.nome || "");
        setProfileField("email", aluno.email || "");
        setProfileField("dataNascimento", aluno.data_nascimento || "");
        setProfileField("anoEscolar", aluno.ano_escolar || "");
        setProfileField(
          "materias",
          Array.isArray(aluno.materias) ? aluno.materias.join("\n") : ""
        );
        setProfileField(
          "atividades",
          Array.isArray(aluno.atividades) ? aluno.atividades.join("\n") : ""
        );
        setProfileField("areaInteresse", aluno.area_interesse || "");
        setProfileField("profissao", aluno.profissao_desejada || "");
        setProfileField("objetivo", aluno.objetivo || "");
        profileStatus.textContent = "Dados carregados da conta autenticada.";
      } catch (error) {
        profileStatus.textContent = error.message;
      }
    }

    profileForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      const submitButton = profileForm.querySelector('button[type="submit"]');
      const formData = new FormData(profileForm);
      const body = {
        nome: String(formData.get("nome") || ""),
        email: String(formData.get("email") || ""),
        dataNascimento: String(formData.get("dataNascimento") || ""),
        anoEscolar: String(formData.get("anoEscolar") || ""),
        materias: String(formData.get("materias") || "")
          .split(/\r?\n/)
          .map(item => item.trim())
          .filter(Boolean),
        atividades: String(formData.get("atividades") || "")
          .split(/\r?\n/)
          .map(item => item.trim())
          .filter(Boolean),
        areaInteresse: String(formData.get("areaInteresse") || ""),
        profissao: String(formData.get("profissao") || ""),
        objetivo: String(formData.get("objetivo") || "")
      };

      submitButton.disabled = true;
      profileStatus.textContent = "Salvando correções...";
      try {
        const response = await fetch("/api/perfil", {
          method: "PUT",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify(body)
        });
        const result = await responseBody(response);
        if (!response.ok) {
          throw new Error(result.erro || "Não foi possível salvar as correções.");
        }
        window.meuFuturoStorage.setIdentity({
          id: result.aluno.id,
          nome: result.aluno.nome,
          email: result.aluno.email
        });
        profileStatus.textContent = "Correções salvas na sua conta.";
      } catch (error) {
        profileStatus.textContent = error.message;
      } finally {
        submitButton.disabled = false;
      }
    });

    loadProfile();
  }

  exportButton.addEventListener("click", async function () {
    exportButton.disabled = true;
    status.textContent = "Preparando sua exportação...";
    try {
      const response = await fetch("/api/dados/exportar", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" }
      });
      const body = await responseBody(response);
      if (!response.ok) {
        throw new Error(body.erro || "Não foi possível exportar seus dados.");
      }

      const accountId = window.meuFuturoStorage.getCurrentAccountId();
      if (accountId) {
        body.dados.dadosLocaisNesteNavegador =
          window.meuFuturoStorage.getAccountData(accountId);
      }
      const blob = new Blob(
        [JSON.stringify(body, null, 2)],
        { type: "application/json;charset=utf-8" }
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "meu-futuro-meus-dados.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 1000);
      status.textContent = "Exportação preparada para download. Ela inclui os dados do servidor e os dados locais desta conta neste navegador.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      exportButton.disabled = false;
    }
  });

  deleteForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    const formData = new FormData(deleteForm);
    const senha = String(formData.get("senha") || "");
    const confirmacao = String(formData.get("confirmacao") || "");
    if (confirmacao !== "EXCLUIR") {
      status.textContent = "Digite EXCLUIR exatamente para confirmar.";
      return;
    }
    if (!window.confirm("A exclusão dos dados ativos da conta é permanente. Deseja continuar?")) {
      return;
    }

    const submitButton = deleteForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    status.textContent = "Excluindo a conta...";
    try {
      const response = await fetch("/api/conta", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ senha, confirmacao })
      });
      const body = await responseBody(response);
      if (!response.ok) {
        throw new Error(body.erro || "Não foi possível excluir a conta.");
      }

      const accountId = window.meuFuturoStorage.getCurrentAccountId();
      window.meuFuturoStorage.clearIdentity();
      if (accountId) window.meuFuturoStorage.clearAccount(accountId);
      localStorage.removeItem("token");
      deleteForm.reset();
      status.textContent = "Conta excluída e dados ativos removidos. Cópias em backups, outros dispositivos ou serviços externos podem permanecer conforme seus próprios prazos.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });
})();
