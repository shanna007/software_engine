/** 字段级与表单级校验规则。 */
export function validateField(name, value) {
  const text = String(value ?? '').trim();
  if (!text) return '必填';
  if (name === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) return '邮箱格式不正确';
  if (name === 'nickname' && (text.length < 2 || text.length > 20)) return '昵称长度 2-20';
  return null;
}
export function validateForm(values) {
  const errors = {};
  for (const name of ['email', 'nickname']) {
    const error = validateField(name, values[name]);
    if (error) errors[name] = error;
  }
  return errors;
}
