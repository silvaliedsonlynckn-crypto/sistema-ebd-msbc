const CLASS_NAMES = ["Maternal", "Primário", "Adolescentes", "Jovens", "Adultos", "Diretoria EBD"];
const STUDENT_CLASS_NAMES = CLASS_NAMES.filter(name => name !== "Diretoria EBD");
const SUPABASE_URL = "https://gozijaqamhvpwpymmgun.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_SVQad8RaSQHOQpTdAN3qpA_RnBGUxd9";
if (!window.supabase || typeof window.supabase.createClient !== "function") {
  const errorBox = document.getElementById("loginError");
  if (errorBox) errorBox.textContent = "Não foi possível carregar a conexão do Supabase. Verifique sua internet e atualize a página.";
  throw new Error("Biblioteca Supabase não carregada. Verifique a conexão com a internet.");
}
window.supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (id) => document.getElementById(id);
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; })();
let data = { students: [], directors: [], attendance: [], points: [], offerings: [] };
let currentUser = null;
let currentProfile = null;
let currentRole = null;
let isLoading = false;
let realtimeChannel = null;

function canManagePeople() { return ["administrador", "secretaria"].includes(currentRole); }
function canManageFinance() { return ["administrador", "secretaria"].includes(currentRole); }
function isAdmin() { return currentRole === "administrador"; }
function setLoginError(message) { $("loginError").textContent = message || ""; }
function setAppVisible(visible) {
  $("loginScreen").classList.toggle("hidden", visible);
  $("appShell").classList.toggle("hidden", !visible);
}
async function loadRemoteData() {
  const names = ["ebd_alunos", "ebd_diretoria", "ebd_frequencias", "ebd_presencas", "ebd_pontuacoes", "ebd_ofertas"];
  const results = await Promise.all(names.map(name => supabase.from(name).select("*")));
  for (let i=0;i<results.length;i++) if (results[i].error) throw results[i].error;
  const [students,directors,frequencies,presences,points,offerings] = results.map(r=>r.data || []);
  data.students = students.map(s=>({id:s.id,name:s.nome,birth:s.nascimento,phone:s.telefone||"",className:s.turma,status:s.status,createdAt:s.criado_em,classHistory:s.historico_turmas||[]}));
  data.directors = directors.map(d=>({id:d.id,name:d.nome,role:d.cargo,phone:d.telefone||"",status:d.status,createdAt:d.criado_em}));
  data.attendance = frequencies.map(f=>{
    const roster = presences.filter(p=>p.frequencia_id===f.id).map(p=>({id:p.pessoa_id,name:p.nome_pessoa,type:p.tipo_pessoa}));
    const presentIds = presences.filter(p=>p.frequencia_id===f.id && p.presente).map(p=>p.pessoa_id);
    return {id:f.id,date:f.data,className:f.turma,roster,presentIds};
  });
  data.points = points.map(p=>({id:p.id,studentId:p.aluno_id,studentName:p.nome_aluno,className:p.turma,amount:p.quantidade,reason:p.motivo,date:p.data}));
  data.offerings = offerings.map(o=>({id:o.id,date:o.data,className:o.turma,amount:Number(o.valor||0),bibles:o.biblias||0,magazines:o.revistas||0}));
  renderAll(); renderRoster();
}
async function saveData() {
  if (isLoading) return;
  try {
    const tasks=[];
    if (canManagePeople()) {
      tasks.push(supabase.from("ebd_alunos").upsert(data.students.map(s=>({id:s.id,nome:s.name,nascimento:s.birth||null,telefone:s.phone||null,turma:s.className,status:s.status,criado_em:s.createdAt,historico_turmas:s.classHistory||[]})),{onConflict:"id"}));
      tasks.push(supabase.from("ebd_diretoria").upsert(data.directors.map(d=>({id:d.id,nome:d.name,cargo:d.role,telefone:d.phone||null,status:d.status,criado_em:d.createdAt})),{onConflict:"id"}));
    }
    if (canManageFinance()) {
      tasks.push(supabase.from("ebd_pontuacoes").upsert(data.points.map(p=>({id:p.id,aluno_id:p.studentId,nome_aluno:p.studentName,turma:p.className,quantidade:p.amount,motivo:p.reason,data:p.date,registrado_por:currentUser.id})),{onConflict:"id"}));
      tasks.push(supabase.from("ebd_ofertas").upsert(data.offerings.map(o=>({id:o.id,data:o.date,turma:o.className,valor:o.amount,biblias:o.bibles,revistas:o.magazines,registrado_por:currentUser.id})),{onConflict:"id"}));
    }
    for (const a of data.attendance) {
      tasks.push((async()=>{
        const {error:freqError}=await supabase.from("ebd_frequencias").upsert({id:a.id,data:a.date,turma:a.className,registrado_por:currentUser.id},{onConflict:"id"});
        if(freqError) throw freqError;
        const rows=(a.roster||[]).map(person=>({frequencia_id:a.id,pessoa_id:person.id,tipo_pessoa:person.type||(a.className==="Diretoria EBD"?"diretoria":"aluno"),nome_pessoa:person.name,presente:a.presentIds.includes(person.id)}));
        if(rows.length){const {error}=await supabase.from("ebd_presencas").upsert(rows,{onConflict:"frequencia_id,pessoa_id,tipo_pessoa"});if(error)throw error;}
      })());
    }
    const results=await Promise.all(tasks);
    for(const result of results) if(result?.error) throw result.error;
    renderAll();
  } catch(error) {
    console.error(error);
    notify("Não foi possível sincronizar: "+(error.message||"verifique sua conexão e permissões"));
  }
}
async function removeRemoteRow(table,id) {
  const {error}=await supabase.from(table).delete().eq("id",id);
  if(error) { notify("Não foi possível excluir: "+error.message); await loadRemoteData(); return false; }
  return true;
}
async function handleAuthSession(session) {
  if(!session){currentUser=null;currentProfile=null;currentRole=null;setAppVisible(false);return;}
  currentUser=session.user;
  const {data:profile,error}=await supabase.from("ebd_usuarios").select("nome,funcao,ativo").eq("id",currentUser.id).single();
  if(error||!profile||!profile.ativo){await supabase.auth.signOut();setLoginError("Seu usuário está inativo ou não possui perfil cadastrado. Procure o administrador.");return;}
  currentProfile=profile;currentRole=profile.funcao;
  $("userDisplay").textContent=profile.nome||currentUser.email;
  $("roleDisplay").textContent=({administrador:"Administrador",secretaria:"Secretaria",professor:"Professor"})[currentRole]||currentRole;
  setAppVisible(true);
  isLoading=true;
  try { await loadRemoteData(); } catch(error) { notify("Erro ao carregar dados: "+error.message); }
  finally { isLoading=false; }
  applyPermissions();
  if (realtimeChannel) await supabase.removeChannel(realtimeChannel);
  realtimeChannel = supabase.channel("ebd-dados-compartilhados")
    .on("postgres_changes", {event:"*",schema:"public",table:"ebd_alunos"}, ()=>refreshRemote())
    .on("postgres_changes", {event:"*",schema:"public",table:"ebd_diretoria"}, ()=>refreshRemote())
    .on("postgres_changes", {event:"*",schema:"public",table:"ebd_frequencias"}, ()=>refreshRemote())
    .on("postgres_changes", {event:"*",schema:"public",table:"ebd_presencas"}, ()=>refreshRemote())
    .on("postgres_changes", {event:"*",schema:"public",table:"ebd_pontuacoes"}, ()=>refreshRemote())
    .on("postgres_changes", {event:"*",schema:"public",table:"ebd_ofertas"}, ()=>refreshRemote())
    .subscribe();
}
async function refreshRemote(){ if(isLoading || !currentUser) return; isLoading=true; try{await loadRemoteData();applyPermissions();}catch(e){console.warn(e);}finally{isLoading=false;} }

function applyPermissions(){
  const hide=(id,condition)=>{const el=$(id);if(el)el.classList.toggle("hidden",!condition);};
  hide("newStudentBtn",canManagePeople()); hide("newDirectorBtn",canManagePeople());
  hide("pointsEntryPanel",canManageFinance()); hide("offeringsEntryPanel",canManageFinance());
  ["savePointsBtn","saveOfferingBtn"].forEach(id=>hide(id,canManageFinance()));
  document.querySelectorAll("[data-edit],[data-delete],[data-director-edit],[data-director-delete]").forEach(el=>el.classList.toggle("hidden",!canManagePeople()));
  if(currentRole==="professor"){hide("markAllBtn",true);}
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function money(value) { return Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }); }
function dateBR(value) { if (!value) return "—"; const [y,m,d] = value.split("-"); return `${d}/${m}/${y}`; }
function escapeHTML(value) { return String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c])); }
function notify(message) {
  const toast = $("toast"); toast.textContent = message; toast.classList.add("show");
  clearTimeout(notify.timer); notify.timer = setTimeout(() => toast.classList.remove("show"), 2600);
}
function activeStudents() { return data.students.filter(s => s.status === "Ativo"); }
function studentName(id) { return data.students.find(s => s.id === id)?.name || "Aluno não encontrado"; }
function activeDirectors() { return data.directors.filter(d => d.status === "Ativo"); }
function activePeopleInClass(className) {
  if (className === "Diretoria EBD") return activeDirectors();
  return activeStudents().filter(s => s.className === className);
}
function initSelects() {
  const classOptions = CLASS_NAMES.map(c => `<option value="${c}">${c}</option>`).join("");
  const studentClassOptions = STUDENT_CLASS_NAMES.map(c => `<option value="${c}">${c}</option>`).join("");
  $("studentClass").innerHTML = studentClassOptions;
  ["attendanceClass","offeringClass"].forEach(id => $(id).innerHTML = classOptions);
  $("studentClassFilter").innerHTML = '<option value="">Todas as classes</option>' + studentClassOptions;
  $("reportClass").innerHTML = '<option value="">Todas as classes</option>' + classOptions;
  $("attendanceDate").value = today; $("offeringDate").value = today; $("pointsDate").value = today;
  $("reportEnd").value = today;
  const firstDay = new Date(); firstDay.setDate(1); $("reportStart").value = firstDay.toISOString().slice(0,10);
}

function showPage(page) {
  document.querySelectorAll(".page").forEach(el => el.classList.toggle("active", el.id === `page-${page}`));
  document.querySelectorAll(".nav-link").forEach(el => el.classList.toggle("active", el.dataset.page === page));
  const names = { dashboard:"Painel", classes:"Classes", students:"Alunos", directors:"Diretoria EBD", attendance:"Presenças", points:"Pontuação", offerings:"Ofertas e materiais", reports:"Relatórios" };
  $("pageTitle").textContent = names[page] || "Painel";
  $("sidebar").classList.remove("open");
  if (page === "attendance") renderRoster();
  if (page === "directors") renderDirectors();
  if (page === "reports") generateReport();
}
function renderDashboard() {
  const active = activeStudents();
  $("statStudents").textContent = active.length;
  $("statClasses").textContent = CLASS_NAMES.length;
  const latestDate = [...data.attendance].sort((a,b) => b.date.localeCompare(a.date))[0]?.date;
  const latestRecords = latestDate ? data.attendance.filter(a => a.date === latestDate) : [];
  const present = latestRecords.reduce((n,a) => n + a.presentIds.length, 0);
  $("statAttendance").textContent = latestDate ? present : "—";
  $("statAttendanceSub").textContent = latestDate ? `Em ${dateBR(latestDate)}` : "Nenhum domingo registrado";
  $("statOfferings").textContent = money(data.offerings.reduce((n,o) => n + Number(o.amount || 0), 0));
  const max = Math.max(1, ...CLASS_NAMES.map(c => activePeopleInClass(c).length));
  $("classOverview").innerHTML = CLASS_NAMES.map(c => {
    const count = activePeopleInClass(c).length;
    return `<div><div class="class-line-top"><b>${c}</b><span>${count} pessoa(s)</span></div><div class="progress"><span style="width:${count/max*100}%"></span></div></div>`;
  }).join("");
  const activities = [
    ...data.students.map(s => ({date:s.createdAt, text:`Aluno cadastrado: ${s.name}`, type:"Matrícula"})),
    ...data.directors.map(d => ({date:d.createdAt, text:`Integrante da diretoria cadastrado: ${d.name}`, type:"Diretoria"})),
    ...data.attendance.map(a => ({date:a.date, text:`Chamada registrada: ${a.className}`, type:"Presenças"})),
    ...data.points.map(p => ({date:p.date, text:`${p.amount} ponto(s) para ${studentName(p.studentId)}`, type:"Pontuação"})),
    ...data.offerings.map(o => ({date:o.date, text:`Oferta registrada: ${o.className} — ${money(o.amount)}`, type:"Oferta"}))
  ].sort((a,b) => (b.date || "").localeCompare(a.date || "")).slice(0,5);
  $("recentActivity").innerHTML = activities.length ? activities.map(a => `<div class="activity-row"><b>${escapeHTML(a.type)}</b><span>${escapeHTML(a.text)}</span><small>${dateBR(a.date)}</small></div>`).join("") : "Ainda não há registros. Comece cadastrando alunos ou registrando um domingo.";
}
function renderClasses() {
  $("classesGrid").innerHTML = CLASS_NAMES.map((c,i) => {
    const count = activePeopleInClass(c).length;
    const icons = ["♧","✎","✦","◇","▤"];
    return `<article class="class-card"><div class="class-symbol">${icons[i] || "♧"}</div><h3>${c}</h3><p>${count} integrante(s) ativo(s)</p></article>`;
  }).join("");
}
function renderStudents() {
  const query = $("studentSearch").value.trim().toLowerCase();
  const cls = $("studentClassFilter").value;
  const status = $("studentStatusFilter").value;
  const filtered = data.students.filter(s => (!query || s.name.toLowerCase().includes(query) || (s.phone || "").toLowerCase().includes(query)) && (!cls || s.className === cls) && (status === "Todos" || s.status === status)).sort((a,b) => a.name.localeCompare(b.name));
  $("studentsTable").innerHTML = filtered.map(s => `<tr>
    <td><div class="person-cell"><div class="person-avatar">${escapeHTML(s.name.charAt(0).toUpperCase())}</div><b>${escapeHTML(s.name)}</b></div></td>
    <td>${dateBR(s.birth)}</td><td>${escapeHTML(s.phone || "—")}</td><td>${escapeHTML(s.className)}</td><td>${dateBR(s.createdAt)}</td>
    <td><span class="status ${s.status === "Ativo" ? "active" : "inactive"}">${s.status}</span></td>
    <td>${canManagePeople() ? `<button class="table-action" data-edit="${s.id}">Editar</button><button class="table-action danger" data-delete="${s.id}">Excluir</button>` : "Somente consulta"}</td>
  </tr>`).join("");
  $("studentsEmpty").classList.toggle("hidden", filtered.length > 0);
  renderStudentOptions();
}
function renderStudentOptions() {
  const current = $("pointsStudent").value;
  const list = activeStudents().sort((a,b) => a.name.localeCompare(b.name));
  $("pointsStudent").innerHTML = list.length ? list.map(s => `<option value="${s.id}">${escapeHTML(s.name)} — ${escapeHTML(s.className)}</option>`).join("") : '<option value="">Cadastre um aluno ativo primeiro</option>';
  if (list.some(s => s.id === current)) $("pointsStudent").value = current;
}
function openStudentDialog(id) {
  if(!canManagePeople()) return notify("Seu perfil não permite alterar alunos.");
  $("studentForm").reset(); $("studentId").value = "";
  $("studentDialogTitle").textContent = id ? "Editar aluno" : "Novo aluno";
  if (id) {
    const s = data.students.find(x => x.id === id); if (!s) return;
    $("studentId").value = s.id; $("studentName").value = s.name; $("studentBirth").value = s.birth;
    $("studentPhone").value = s.phone || ""; $("studentClass").value = s.className; $("studentStatus").value = s.status;
  } else { $("studentStatus").value = "Ativo"; }
  $("studentDialog").showModal();
}
function saveStudent(event) {
  if(!canManagePeople()) { event.preventDefault(); return notify("Sem permissão para cadastrar alunos."); }
  event.preventDefault();
  const id = $("studentId").value, name = $("studentName").value.trim(), birth = $("studentBirth").value;
  if (!name || !birth || !$("studentClass").value) return notify("Preencha nome, nascimento e classe.");
  if (id) {
    const s = data.students.find(x => x.id === id);
    if (s) {
      const oldClass = s.className;
      s.name = name; s.birth = birth; s.phone = $("studentPhone").value.trim(); s.status = $("studentStatus").value;
      if (oldClass !== $("studentClass").value) {
        s.classHistory = s.classHistory || [{ className: oldClass, from: s.createdAt, to: today }];
        s.classHistory.push({ className: $("studentClass").value, from: today, to: null });
        s.className = $("studentClass").value;
      }
    }
    notify("Cadastro atualizado.");
  } else {
    data.students.push({ id:uid(), name, birth, phone:$("studentPhone").value.trim(), className:$("studentClass").value, status:$("studentStatus").value, createdAt:today, classHistory:[{className:$("studentClass").value,from:today,to:null}] });
    notify("Aluno cadastrado com sucesso.");
  }
  $("studentDialog").close(); saveData();
}
function renderDirectors() {
  const query = $("directorSearch").value.trim().toLowerCase();
  const status = $("directorStatusFilter").value;
  const filtered = data.directors.filter(d =>
    (!query || d.name.toLowerCase().includes(query) || (d.phone || "").toLowerCase().includes(query) || (d.role || "").toLowerCase().includes(query)) &&
    (status === "Todos" || d.status === status)
  ).sort((a,b) => a.name.localeCompare(b.name));
  $("directorsTable").innerHTML = filtered.map(d => `<tr>
    <td><div class="person-cell"><div class="person-avatar">${escapeHTML(d.name.charAt(0).toUpperCase())}</div><b>${escapeHTML(d.name)}</b></div></td>
    <td>${escapeHTML(d.role)}</td><td>${escapeHTML(d.phone || "—")}</td><td>${dateBR(d.createdAt)}</td>
    <td><span class="status ${d.status === "Ativo" ? "active" : "inactive"}">${escapeHTML(d.status)}</span></td>
    <td>${canManagePeople() ? `<button class="table-action" data-director-edit="${d.id}">Editar</button><button class="table-action danger" data-director-delete="${d.id}">Excluir</button>` : "Somente consulta"}</td>
  </tr>`).join("");
  $("directorsEmpty").classList.toggle("hidden", filtered.length > 0);
}
function openDirectorDialog(id) {
  if(!canManagePeople()) return notify("Seu perfil não permite alterar a diretoria.");
  $("directorForm").reset(); $("directorId").value = "";
  $("directorDialogTitle").textContent = id ? "Editar integrante" : "Novo integrante";
  if (id) {
    const d = data.directors.find(x => x.id === id); if (!d) return;
    $("directorId").value = d.id; $("directorName").value = d.name;
    $("directorRole").value = d.role; $("directorPhone").value = d.phone || "";
    $("directorStatus").value = d.status;
  } else $("directorStatus").value = "Ativo";
  $("directorDialog").showModal();
}
function saveDirector(event) {
  if(!canManagePeople()) { event.preventDefault(); return notify("Sem permissão para cadastrar a diretoria."); }
  event.preventDefault();
  const id = $("directorId").value;
  const name = $("directorName").value.trim();
  const role = $("directorRole").value.trim();
  if (!name || !role) return notify("Informe o nome e a função do integrante.");
  if (id) {
    const d = data.directors.find(x => x.id === id);
    if (d) {
      d.name = name; d.role = role; d.phone = $("directorPhone").value.trim();
      d.status = $("directorStatus").value;
    }
    notify("Cadastro da diretoria atualizado.");
  } else {
    data.directors.push({ id:uid(), name, role, phone:$("directorPhone").value.trim(), status:$("directorStatus").value, createdAt:today });
    notify("Integrante cadastrado na diretoria.");
  }
  $("directorDialog").close(); saveData();
}
function renderRoster() {
  const cls = $("attendanceClass").value;
  const list = activePeopleInClass(cls).sort((a,b) => a.name.localeCompare(b.name));
  const existing = data.attendance.find(a => a.date === $("attendanceDate").value && a.className === cls);
  const checked = new Set(existing?.presentIds || []);
  $("attendanceClassTitle").textContent = cls || "Alunos da classe";
  $("attendanceCount").textContent = `${list.length} integrante(s) ativo(s). Marque quem esteve presente.`;
  $("attendanceRoster").innerHTML = list.length ? list.map(s => `<label class="roster-item"><input type="checkbox" value="${s.id}" ${checked.has(s.id) ? "checked" : ""}><span>${escapeHTML(s.name)}</span></label>`).join("") : '<div class="empty-state">Não há alunos ativos nesta classe.</div>';
  updateAttendanceCount();
}
function updateAttendanceCount() {
  const total = $("attendanceRoster").querySelectorAll('input[type="checkbox"]').length;
  const marked = $("attendanceRoster").querySelectorAll('input[type="checkbox"]:checked').length;
  if (total) $("attendanceCount").textContent = `${marked} presente(s) marcado(s) de ${total} aluno(s).`;
}
function saveAttendance() {
  const date = $("attendanceDate").value, className = $("attendanceClass").value;
  if (!date || !className) return notify("Informe a data e a classe.");
  const students = activePeopleInClass(className);
  const presentIds = [...$("attendanceRoster").querySelectorAll('input:checked')].map(el => el.value);
  const previous = data.attendance.find(a => a.date === date && a.className === className);
  const record = { id:previous?.id || uid(), date, className, presentIds, roster:students.map(s => ({id:s.id,name:s.name,type:className === "Diretoria EBD" ? "diretoria" : "aluno"})) };
  const index = data.attendance.findIndex(a => a.date === date && a.className === className);
  if (index >= 0) data.attendance[index] = {...data.attendance[index], ...record}; else data.attendance.push(record);
  saveData(); notify("Chamada salva com sucesso.");
}
function renderAttendanceHistory() {
  const rows = [...data.attendance].sort((a,b) => b.date.localeCompare(a.date));
  $("attendanceHistory").innerHTML = rows.map(a => {
    const total = (a.roster || []).length, p = a.presentIds.length;
    return `<tr><td>${dateBR(a.date)}</td><td>${escapeHTML(a.className)}</td><td>${p}</td><td>${Math.max(0,total-p)}</td><td>${total}</td></tr>`;
  }).join("");
  $("attendanceHistoryEmpty").classList.toggle("hidden", rows.length > 0);
}
function savePoints() {
  if(!canManageFinance()) return notify("Seu perfil não permite lançar pontuação.");
  const studentId = $("pointsStudent").value, amount = Number($("pointsAmount").value), reason = $("pointsReason").value.trim(), date = $("pointsDate").value;
  const student = data.students.find(s => s.id === studentId);
  if (!student || !Number.isInteger(amount) || amount <= 0 || !reason || !date) return notify("Selecione o aluno e informe pontos, motivo e data.");
  data.points.push({id:uid(),studentId,studentName:student.name,className:student.className,amount,reason,date});
  $("pointsAmount").value = ""; $("pointsReason").value = "";
  saveData(); notify("Pontuação lançada.");
}
function renderPoints() {
  const q = $("pointsSearch").value.trim().toLowerCase();
  const rows = [...data.points].filter(p => p.studentName.toLowerCase().includes(q)).sort((a,b) => b.date.localeCompare(a.date));
  $("pointsHistory").innerHTML = rows.map(p => `<tr><td>${dateBR(p.date)}</td><td>${escapeHTML(p.studentName)}</td><td>${escapeHTML(p.className)}</td><td>${escapeHTML(p.reason)}</td><td><b>+${p.amount}</b></td></tr>`).join("");
  $("pointsEmpty").classList.toggle("hidden", rows.length > 0);
}
function saveOffering() {
  if(!canManageFinance()) return notify("Seu perfil não permite registrar ofertas.");
  const date = $("offeringDate").value, className = $("offeringClass").value;
  const amount = Number($("offeringAmount").value || 0), bibles = Number($("offeringBibles").value || 0), magazines = Number($("offeringMagazines").value || 0);
  if (!date || !className || amount < 0 || bibles < 0 || magazines < 0 || !Number.isFinite(amount+bibles+magazines)) return notify("Confira os dados informados.");
  const index = data.offerings.findIndex(o => o.date === date && o.className === className);
  const record = {id:uid(),date,className,amount,bibles,magazines};
  if (index >= 0) data.offerings[index] = record; else data.offerings.push(record);
  saveData(); notify("Registro de oferta e materiais salvo.");
}
function renderOfferings() {
  const rows = [...data.offerings].sort((a,b) => b.date.localeCompare(a.date));
  $("offeringsHistory").innerHTML = rows.map(o => `<tr><td>${dateBR(o.date)}</td><td>${escapeHTML(o.className)}</td><td>${money(o.amount)}</td><td>${o.bibles}</td><td>${o.magazines}</td></tr>`).join("");
  $("offeringsEmpty").classList.toggle("hidden", rows.length > 0);
}
function generateReport() {
  const start = $("reportStart").value, end = $("reportEnd").value, cls = $("reportClass").value;
  const attendance = data.attendance.filter(a => a.date >= start && a.date <= end && (!cls || a.className === cls));
  const offerings = data.offerings.filter(o => o.date >= start && o.date <= end && (!cls || o.className === cls));
  const totalPresent = attendance.reduce((n,a) => n + a.presentIds.length, 0);
  const totalAbsent = attendance.reduce((n,a) => n + Math.max(0,(a.roster || []).length-a.presentIds.length), 0);
  const totalMoney = offerings.reduce((n,o) => n + Number(o.amount), 0);
  const totalBibles = offerings.reduce((n,o) => n + Number(o.bibles), 0);
  const totalMagazines = offerings.reduce((n,o) => n + Number(o.magazines), 0);
  $("reportSummary").innerHTML = [
    ["Pessoas ativas", cls ? activePeopleInClass(cls).length : activeStudents().length + activeDirectors().length],
    ["Presenças", totalPresent], ["Ausências", totalAbsent], ["Ofertas", money(totalMoney)]
  ].map(([label,value]) => `<div class="report-kpi"><span>${label}</span><b>${value}</b></div>`).join("");
  $("reportTable").innerHTML = CLASS_NAMES.filter(c => !cls || c === cls).map(c => {
    const count = activePeopleInClass(c).length;
    const pres = attendance.filter(a => a.className === c).reduce((n,a) => n+a.presentIds.length,0);
    const off = offerings.filter(o => o.className === c);
    return `<tr><td>${c}</td><td>${count}</td><td>${pres}</td><td>${money(off.reduce((n,o)=>n+Number(o.amount),0))}</td><td>${off.reduce((n,o)=>n+Number(o.bibles),0)}</td><td>${off.reduce((n,o)=>n+Number(o.magazines),0)}</td></tr>`;
  }).join("");
  const dates = [...new Set([...attendance.map(a=>a.date),...offerings.map(o=>o.date)])].sort((a,b)=>b.localeCompare(a));
  $("sundayReportTable").innerHTML = dates.map(date => {
    const dayA = attendance.filter(a=>a.date===date), dayO = offerings.filter(o=>o.date===date);
    const present = dayA.reduce((n,a)=>n+a.presentIds.length,0);
    const absent = dayA.reduce((n,a)=>n+Math.max(0,(a.roster||[]).length-a.presentIds.length),0);
    return `<tr><td>${dateBR(date)}</td><td>${activeStudents().length + activeDirectors().length}</td><td>${present}</td><td>${absent}</td><td>${money(dayO.reduce((n,o)=>n+Number(o.amount),0))}</td><td>${dayO.reduce((n,o)=>n+Number(o.bibles),0)}</td><td>${dayO.reduce((n,o)=>n+Number(o.magazines),0)}</td></tr>`;
  }).join("");
}
function renderAll() {
  renderDashboard(); renderClasses(); renderStudents(); renderDirectors(); renderAttendanceHistory(); renderPoints(); renderOfferings();
}
$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();
  setLoginError("");

  const button = $("loginButton");
  button.disabled = true;
  button.textContent = "Entrando...";

  try {
    const { error } = await supabase.auth.signInWithPassword({
      email: $("loginEmail").value.trim(),
      password: $("loginPassword").value
    });

    if (error) setLoginError("Não foi possível entrar. Confira seu e-mail e senha.");
  } catch (error) {
    setLoginError(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Entrar";
  }
});

$("forgotPasswordBtn").addEventListener("click", async () => {
  const email = $("loginEmail").value.trim();

  if (!email) {
    setLoginError("Digite seu e-mail antes de solicitar a recuperação.");
    return;
  }

  setLoginError("");

  const button = $("forgotPasswordBtn");
  button.disabled = true;
  button.textContent = "Enviando...";

  try {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin
    });

    if (error) {
      setLoginError(error.message);
    } else {
      setLoginError("Enviamos um link para seu e-mail. Abra-o para cadastrar uma nova senha.");
    }
  } catch (error) {
    setLoginError(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Esqueci minha senha";
  }
});
$("resetPasswordForm").addEventListener("submit", async event => {
  event.preventDefault();

  const password = $("newPassword").value;
  const confirmPassword = $("confirmPassword").value;
  const errorBox = $("resetPasswordError");

  errorBox.textContent = "";

  if (password.length < 6) {
    errorBox.textContent = "A senha precisa ter pelo menos 6 caracteres.";
    return;
  }

  if (password !== confirmPassword) {
    errorBox.textContent = "As senhas não são iguais.";
    return;
  }

  const button = $("resetPasswordButton");
  button.disabled = true;
  button.textContent = "Salvando...";

  const { error } = await supabase.auth.updateUser({
    password: password
  });

  button.disabled = false;
  button.textContent = "Salvar nova senha";

  if (error) {
    errorBox.textContent = error.message;
    return;
  }

  await supabase.auth.signOut();

  $("resetPasswordForm").classList.add("hidden");
  $("loginForm").classList.remove("hidden");
  setLoginError("Senha alterada com sucesso! Entre com sua nova senha.");
  $("newPassword").value = "";
  $("confirmPassword").value = "";
});
$("logoutBtn").addEventListener("click", () => supabase.auth.signOut());
supabase.auth.onAuthStateChange((event, session) => {
  if (event === "PASSWORD_RECOVERY") {
    $("loginForm").classList.add("hidden");
    $("resetPasswordForm").classList.remove("hidden");
    return;
  }

  setTimeout(() => handleAuthSession(session), 0);
});

document.querySelectorAll(".nav-link").forEach(btn => btn.addEventListener("click", () => showPage(btn.dataset.page)));
document.querySelectorAll("[data-go]").forEach(btn => btn.addEventListener("click", () => showPage(btn.dataset.go)));
$("mobileMenu").addEventListener("click", () => $("sidebar").classList.toggle("open"));
$("newStudentBtn").addEventListener("click", () => openStudentDialog());
$("newDirectorBtn").addEventListener("click", () => openDirectorDialog());
$("closeDirectorDialog").addEventListener("click", () => $("directorDialog").close());
$("cancelDirectorBtn").addEventListener("click", () => $("directorDialog").close());
$("directorForm").addEventListener("submit", saveDirector);
$("directorSearch").addEventListener("input", renderDirectors);
$("directorStatusFilter").addEventListener("change", renderDirectors);
$("directorsTable").addEventListener("click", event => {
  const edit = event.target.closest("[data-director-edit]");
  const del = event.target.closest("[data-director-delete]");
  if (edit) openDirectorDialog(edit.dataset.directorEdit);
  if (del) {
    const d = data.directors.find(x => x.id === del.dataset.directorDelete);
    if (d && confirm(`Excluir definitivamente o cadastro de ${d.name}? Os históricos de presença já registrados serão mantidos.`)) {
      if(isAdmin()) { data.directors = data.directors.filter(x => x.id !== d.id); removeRemoteRow("ebd_diretoria",d.id).then(ok=>{if(ok){saveData();notify("Integrante excluído da diretoria.");}}); } else notify("Somente o administrador pode excluir.");
    }
  }
});
$("closeStudentDialog").addEventListener("click", () => $("studentDialog").close());
$("cancelStudentBtn").addEventListener("click", () => $("studentDialog").close());
$("studentForm").addEventListener("submit", saveStudent);
$("studentsTable").addEventListener("click", event => {
  const edit = event.target.closest("[data-edit]"), del = event.target.closest("[data-delete]");
  if (edit) openStudentDialog(edit.dataset.edit);
  if (del) {
    const s = data.students.find(x => x.id === del.dataset.delete);
    if (s && confirm(`Excluir definitivamente o cadastro de ${s.name}? Os históricos já registrados serão mantidos.`)) {
      if(isAdmin()) { data.students = data.students.filter(x => x.id !== s.id); removeRemoteRow("ebd_alunos",s.id).then(ok=>{if(ok){saveData();notify("Cadastro excluído.");}}); } else notify("Somente o administrador pode excluir.");
    }
  }
});
["studentSearch","studentClassFilter","studentStatusFilter"].forEach(id => $(id).addEventListener(id === "studentSearch" ? "input" : "change", renderStudents));
$("attendanceClass").addEventListener("change", renderRoster);
$("attendanceDate").addEventListener("change", renderRoster);
$("attendanceRoster").addEventListener("change", updateAttendanceCount);
$("markAllBtn").addEventListener("click", () => { $("attendanceRoster").querySelectorAll('input[type="checkbox"]').forEach(el => el.checked = true); updateAttendanceCount(); });
$("saveAttendanceBtn").addEventListener("click", saveAttendance);
$("savePointsBtn").addEventListener("click", savePoints);
$("pointsSearch").addEventListener("input", renderPoints);
$("saveOfferingBtn").addEventListener("click", saveOffering);
$("generateReportBtn").addEventListener("click", generateReport);
$("printReportBtn").addEventListener("click", () => { generateReport(); window.print(); });
$("todayLabel").textContent = new Date().toLocaleDateString("pt-BR", {weekday:"short", day:"2-digit", month:"long", year:"numeric"});
initSelects();
setAppVisible(false);
supabase.auth.getSession().then(({data:{session}})=>handleAuthSession(session));
showPage("dashboard");
